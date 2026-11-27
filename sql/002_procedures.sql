/* =====================================================================
   Procedures de carga e manutenção
   ===================================================================== */

/* Aplica uma carga da staging na tabela fato de forma idempotente:
   apaga o intervalo (assinatura + datas) e insere os dados novos.
   Os exports do Cost Management regravam o mês inteiro a cada execução. */
CREATE OR ALTER PROCEDURE etl.usp_ApplyCostLoad
    @LoadId          UNIQUEIDENTIFIER,
    @SubscriptionId  NVARCHAR(36),
    @StartDate       DATE,
    @EndDate         DATE,
    @SubscriptionName NVARCHAR(200) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    BEGIN TRAN;

    DELETE FROM cost.CostDaily
     WHERE SubscriptionId = @SubscriptionId
       AND ChargeDate BETWEEN @StartDate AND @EndDate;

    INSERT INTO cost.CostDaily (
        ChargeDate, SubscriptionId, ResourceGroup, ResourceId, ResourceName, ResourceType,
        ServiceName, ServiceCategory, RegionName, MeterCategory, MeterName, ChargeCategory,
        PricingCategory, CommitmentDiscountType, CommitmentDiscountStatus, CommitmentDiscountName,
        CommitmentEligible, BillingCurrency, BilledCost, EffectiveCost, ListCost,
        BilledCostBRL, EffectiveCostBRL, ListCostBRL, ConsumedQuantity, ConsumedUnit, Tags, SourceRunId)
    SELECT
        ChargeDate, SubscriptionId, ResourceGroup, ResourceId, ResourceName, ResourceType,
        ServiceName, ServiceCategory, RegionName, MeterCategory, MeterName, ChargeCategory,
        PricingCategory, CommitmentDiscountType, CommitmentDiscountStatus, CommitmentDiscountName,
        CommitmentEligible, BillingCurrency, BilledCost, EffectiveCost, ListCost,
        BilledCostBRL, EffectiveCostBRL, ListCostBRL, ConsumedQuantity, ConsumedUnit, Tags, SourceRunId
    FROM cost.CostDaily_Stage
    WHERE LoadId = @LoadId
      AND ChargeDate BETWEEN @StartDate AND @EndDate;

    DECLARE @rows BIGINT = @@ROWCOUNT;

    DELETE FROM cost.CostDaily_Stage WHERE LoadId = @LoadId;

    /* Garante a assinatura na dimensão */
    MERGE dim.Subscription AS t
    USING (SELECT @SubscriptionId AS SubscriptionId, COALESCE(@SubscriptionName, @SubscriptionId) AS SubscriptionName) AS s
       ON t.SubscriptionId = s.SubscriptionId
    WHEN MATCHED AND @SubscriptionName IS NOT NULL AND t.SubscriptionName <> s.SubscriptionName
        THEN UPDATE SET SubscriptionName = s.SubscriptionName, UpdatedAt = SYSUTCDATETIME()
    WHEN NOT MATCHED
        THEN INSERT (SubscriptionId, SubscriptionName) VALUES (s.SubscriptionId, s.SubscriptionName);

    COMMIT;

    /* Atualiza o inventário de tags com o último valor visto de cada recurso */
    ;WITH latest AS (
        SELECT c.ResourceId, CAST(j.[key] AS NVARCHAR(256)) COLLATE DATABASE_DEFAULT AS TagKey,
               CAST(j.[value] AS NVARCHAR(256)) COLLATE DATABASE_DEFAULT AS TagValue,
               c.ChargeDate,
               ROW_NUMBER() OVER (PARTITION BY c.ResourceId, j.[key] ORDER BY c.ChargeDate DESC) AS rn
        FROM cost.CostDaily c
        CROSS APPLY OPENJSON(c.Tags) j
        WHERE c.SubscriptionId = @SubscriptionId
          AND c.ChargeDate BETWEEN @StartDate AND @EndDate
          AND c.ResourceId IS NOT NULL
          AND ISJSON(c.Tags) = 1
    )
    MERGE cost.ResourceTag AS t
    USING (SELECT ResourceId, TagKey, TagValue, ChargeDate FROM latest WHERE rn = 1) AS s
       ON t.ResourceId = s.ResourceId AND t.TagKey = s.TagKey
    WHEN MATCHED AND s.ChargeDate >= t.LastSeen
        THEN UPDATE SET TagValue = s.TagValue, LastSeen = s.ChargeDate
    WHEN NOT MATCHED
        THEN INSERT (ResourceId, TagKey, TagValue, SubscriptionId, LastSeen)
             VALUES (s.ResourceId, s.TagKey, s.TagValue, @SubscriptionId, s.ChargeDate);

    SELECT @rows AS RowsLoaded;
END
GO

/* Limpeza de staging órfã (cargas que falharam) */
CREATE OR ALTER PROCEDURE etl.usp_CleanupStage
AS
BEGIN
    SET NOCOUNT ON;
    DELETE s FROM cost.CostDaily_Stage s
    WHERE NOT EXISTS (
        SELECT 1 FROM etl.IngestionLog l
        WHERE l.Status = 'Running' AND l.LoadId = s.LoadId
          AND l.StartedAt > DATEADD(HOUR, -6, SYSUTCDATETIME()));
END
GO

/* Retenção: mantém N meses de detalhe (padrão 25 meses = comparação ano contra ano) */
CREATE OR ALTER PROCEDURE etl.usp_ApplyRetention
    @Months INT = 25
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @cut DATE = DATEFROMPARTS(YEAR(DATEADD(MONTH, -@Months, GETUTCDATE())), MONTH(DATEADD(MONTH, -@Months, GETUTCDATE())), 1);
    DELETE FROM cost.CostDaily WHERE ChargeDate < @cut;
    DELETE FROM finops.Anomaly WHERE AnomalyDate < @cut;
    DELETE FROM etl.IngestionLog WHERE StartedAt < @cut;
    DELETE FROM sec.AuditLog WHERE EventTime < DATEADD(MONTH, -13, SYSUTCDATETIME());
END
GO
