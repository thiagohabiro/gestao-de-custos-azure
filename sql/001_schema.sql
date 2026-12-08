/* =====================================================================
   Azure FinOps Dashboard - Esquema do banco (Azure SQL Database)
   Idempotente: pode ser executado várias vezes.
   Modelo de dados baseado no FinOps Open Cost & Usage Specification (FOCUS 1.0)
   ===================================================================== */

IF SCHEMA_ID('dim')    IS NULL EXEC('CREATE SCHEMA dim');
IF SCHEMA_ID('cost')   IS NULL EXEC('CREATE SCHEMA cost');
IF SCHEMA_ID('finops') IS NULL EXEC('CREATE SCHEMA finops');
IF SCHEMA_ID('sec')    IS NULL EXEC('CREATE SCHEMA sec');
IF SCHEMA_ID('etl')    IS NULL EXEC('CREATE SCHEMA etl');
GO

/* ---------------------------------------------------------------------
   Dimensão de assinaturas (metadados de negócio editáveis no portal)
   --------------------------------------------------------------------- */
IF OBJECT_ID('dim.Subscription') IS NULL
CREATE TABLE dim.Subscription (
    SubscriptionId    NVARCHAR(36)  NOT NULL CONSTRAINT PK_Subscription PRIMARY KEY,
    SubscriptionName  NVARCHAR(200) NOT NULL,
    BusinessOwner     NVARCHAR(200) NULL,
    CostCenter        NVARCHAR(100) NULL,
    Environment       NVARCHAR(50)  NULL,      -- Produção, Homologação, Dev, Sandbox
    IsActive          BIT           NOT NULL CONSTRAINT DF_Subscription_IsActive DEFAULT 1,
    CreatedAt         DATETIME2(0)  NOT NULL CONSTRAINT DF_Subscription_CreatedAt DEFAULT SYSUTCDATETIME(),
    UpdatedAt         DATETIME2(0)  NOT NULL CONSTRAINT DF_Subscription_UpdatedAt DEFAULT SYSUTCDATETIME()
);
GO

/* ---------------------------------------------------------------------
   Fato de custos diários (agregado por dia/recurso/medidor)
   Valores *BRL já convertidos na carga (finops.FxRate)
   --------------------------------------------------------------------- */
IF OBJECT_ID('cost.CostDaily') IS NULL
CREATE TABLE cost.CostDaily (
    ChargeDate                DATE           NOT NULL,
    SubscriptionId            NVARCHAR(36)   NOT NULL,
    ResourceGroup             NVARCHAR(90)   NULL,
    ResourceId                NVARCHAR(512)  NULL,
    ResourceName              NVARCHAR(260)  NULL,
    ResourceType              NVARCHAR(200)  NULL,
    ServiceName               NVARCHAR(200)  NULL,
    ServiceCategory           NVARCHAR(100)  NULL,
    RegionName                NVARCHAR(100)  NULL,
    MeterCategory             NVARCHAR(200)  NULL,
    MeterName                 NVARCHAR(200)  NULL,
    ChargeCategory            NVARCHAR(50)   NULL,   -- Usage, Purchase, Tax, Credit, Adjustment
    PricingCategory           NVARCHAR(50)   NULL,   -- Standard (on-demand), Committed, Dynamic (spot)
    CommitmentDiscountType    NVARCHAR(50)   NULL,   -- Reservation, Savings Plan
    CommitmentDiscountStatus  NVARCHAR(20)   NULL,   -- Used, Unused
    CommitmentDiscountName    NVARCHAR(260)  NULL,
    CommitmentEligible        BIT            NULL,   -- x_CommitmentDiscountSpendEligibility
    BillingCurrency           CHAR(3)        NOT NULL,
    BilledCost                DECIMAL(19,6)  NOT NULL,
    EffectiveCost             DECIMAL(19,6)  NOT NULL,
    ListCost                  DECIMAL(19,6)  NULL,
    BilledCostBRL             DECIMAL(19,6)  NOT NULL,
    EffectiveCostBRL          DECIMAL(19,6)  NOT NULL,
    ListCostBRL               DECIMAL(19,6)  NULL,
    ConsumedQuantity          DECIMAL(19,6)  NULL,
    ConsumedUnit              NVARCHAR(100)  NULL,
    Tags                      NVARCHAR(4000) NULL,   -- JSON com chaves normalizadas em minúsculas
    SourceRunId               NVARCHAR(64)   NULL,
    LoadedAt                  DATETIME2(0)   NOT NULL CONSTRAINT DF_CostDaily_LoadedAt DEFAULT SYSUTCDATETIME()
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'CCI_CostDaily')
    CREATE CLUSTERED COLUMNSTORE INDEX CCI_CostDaily ON cost.CostDaily;
GO

/* Staging: mesma estrutura + LoadId (permite cargas paralelas) */
IF OBJECT_ID('cost.CostDaily_Stage') IS NULL
CREATE TABLE cost.CostDaily_Stage (
    LoadId                    UNIQUEIDENTIFIER NOT NULL,
    ChargeDate                DATE           NOT NULL,
    SubscriptionId            NVARCHAR(36)   NOT NULL,
    ResourceGroup             NVARCHAR(90)   NULL,
    ResourceId                NVARCHAR(512)  NULL,
    ResourceName              NVARCHAR(260)  NULL,
    ResourceType              NVARCHAR(200)  NULL,
    ServiceName               NVARCHAR(200)  NULL,
    ServiceCategory           NVARCHAR(100)  NULL,
    RegionName                NVARCHAR(100)  NULL,
    MeterCategory             NVARCHAR(200)  NULL,
    MeterName                 NVARCHAR(200)  NULL,
    ChargeCategory            NVARCHAR(50)   NULL,
    PricingCategory           NVARCHAR(50)   NULL,
    CommitmentDiscountType    NVARCHAR(50)   NULL,
    CommitmentDiscountStatus  NVARCHAR(20)   NULL,
    CommitmentDiscountName    NVARCHAR(260)  NULL,
    CommitmentEligible        BIT            NULL,
    BillingCurrency           CHAR(3)        NOT NULL,
    BilledCost                DECIMAL(19,6)  NOT NULL,
    EffectiveCost             DECIMAL(19,6)  NOT NULL,
    ListCost                  DECIMAL(19,6)  NULL,
    BilledCostBRL             DECIMAL(19,6)  NOT NULL,
    EffectiveCostBRL          DECIMAL(19,6)  NOT NULL,
    ListCostBRL               DECIMAL(19,6)  NULL,
    ConsumedQuantity          DECIMAL(19,6)  NULL,
    ConsumedUnit              NVARCHAR(100)  NULL,
    Tags                      NVARCHAR(4000) NULL,
    SourceRunId               NVARCHAR(64)   NULL,
    INDEX IX_Stage_LoadId CLUSTERED (LoadId)
);
GO

/* Inventário de tags atual por recurso (alimenta filtros e governança) */
IF OBJECT_ID('cost.ResourceTag') IS NULL
CREATE TABLE cost.ResourceTag (
    ResourceId      NVARCHAR(512) NOT NULL,
    TagKey          NVARCHAR(256) NOT NULL,
    TagValue        NVARCHAR(256) NULL,
    SubscriptionId  NVARCHAR(36)  NOT NULL,
    LastSeen        DATE          NOT NULL,
    CONSTRAINT PK_ResourceTag PRIMARY KEY (ResourceId, TagKey)
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_ResourceTag_Key')
    CREATE INDEX IX_ResourceTag_Key ON cost.ResourceTag (TagKey, TagValue) INCLUDE (SubscriptionId);
GO

/* ---------------------------------------------------------------------
   FinOps: câmbio, orçamentos, anomalias, recomendações, políticas
   --------------------------------------------------------------------- */
IF OBJECT_ID('finops.FxRate') IS NULL
CREATE TABLE finops.FxRate (
    CurrencyCode  CHAR(3)        NOT NULL,
    RateDate      DATE           NOT NULL,
    RateToBRL     DECIMAL(18,8)  NOT NULL,
    Source        NVARCHAR(50)   NOT NULL CONSTRAINT DF_FxRate_Source DEFAULT 'BCB-PTAX',
    CONSTRAINT PK_FxRate PRIMARY KEY (CurrencyCode, RateDate)
);
GO

IF OBJECT_ID('finops.Budget') IS NULL
CREATE TABLE finops.Budget (
    BudgetId          INT IDENTITY(1,1) CONSTRAINT PK_Budget PRIMARY KEY,
    BudgetName        NVARCHAR(200)  NOT NULL,
    ScopeType         NVARCHAR(20)   NOT NULL,   -- Subscription | ResourceGroup
    SubscriptionId    NVARCHAR(36)   NOT NULL,
    ResourceGroup     NVARCHAR(90)   NULL,
    MonthlyAmount     DECIMAL(19,2)  NOT NULL,
    StartDate         DATE           NOT NULL,
    EndDate           DATE           NULL,
    AlertThresholds   NVARCHAR(50)   NOT NULL CONSTRAINT DF_Budget_Thr DEFAULT '50,80,100',
    OwnerEmail        NVARCHAR(256)  NULL,
    IsActive          BIT            NOT NULL CONSTRAINT DF_Budget_Active DEFAULT 1,
    CreatedBy         NVARCHAR(256)  NULL,
    CreatedAt         DATETIME2(0)   NOT NULL CONSTRAINT DF_Budget_CreatedAt DEFAULT SYSUTCDATETIME(),
    UpdatedBy         NVARCHAR(256)  NULL,
    UpdatedAt         DATETIME2(0)   NOT NULL CONSTRAINT DF_Budget_UpdatedAt DEFAULT SYSUTCDATETIME(),
    CONSTRAINT CK_Budget_Scope CHECK (ScopeType IN ('Subscription','ResourceGroup')),
    CONSTRAINT CK_Budget_RG CHECK (ScopeType = 'Subscription' OR ResourceGroup IS NOT NULL),
    CONSTRAINT CK_Budget_Amount CHECK (MonthlyAmount > 0)
);
GO

IF OBJECT_ID('finops.Anomaly') IS NULL
CREATE TABLE finops.Anomaly (
    AnomalyId        BIGINT IDENTITY(1,1) CONSTRAINT PK_Anomaly PRIMARY KEY,
    AnomalyDate      DATE           NOT NULL,
    SubscriptionId   NVARCHAR(36)   NOT NULL,
    Dimension        NVARCHAR(30)   NOT NULL,     -- Subscription | Service | ResourceGroup
    DimensionValue   NVARCHAR(260)  NOT NULL,
    ActualCost       DECIMAL(19,2)  NOT NULL,
    ExpectedCost     DECIMAL(19,2)  NOT NULL,
    UpperBound       DECIMAL(19,2)  NOT NULL,
    DeltaCost        DECIMAL(19,2)  NOT NULL,
    DeltaPct         DECIMAL(9,2)   NULL,
    Score            DECIMAL(9,2)   NOT NULL,
    Severity         NVARCHAR(10)   NOT NULL,     -- Baixa | Média | Alta | Crítica
    Status           NVARCHAR(20)   NOT NULL CONSTRAINT DF_Anomaly_Status DEFAULT 'Nova',
    Comment          NVARCHAR(1000) NULL,
    DetectedAt       DATETIME2(0)   NOT NULL CONSTRAINT DF_Anomaly_DetectedAt DEFAULT SYSUTCDATETIME(),
    UpdatedBy        NVARCHAR(256)  NULL,
    UpdatedAt        DATETIME2(0)   NULL,
    CONSTRAINT UQ_Anomaly UNIQUE (AnomalyDate, SubscriptionId, Dimension, DimensionValue),
    CONSTRAINT CK_Anomaly_Status CHECK (Status IN ('Nova','Em análise','Esperada','Resolvida'))
);
GO

IF OBJECT_ID('finops.AdvisorRecommendation') IS NULL
CREATE TABLE finops.AdvisorRecommendation (
    RecommendationId  NVARCHAR(450)  NOT NULL CONSTRAINT PK_Advisor PRIMARY KEY,
    SubscriptionId    NVARCHAR(36)   NOT NULL,
    ResourceGroup     NVARCHAR(90)   NULL,
    ResourceId        NVARCHAR(512)  NULL,
    ImpactedField     NVARCHAR(200)  NULL,
    ImpactedValue     NVARCHAR(260)  NULL,
    Impact            NVARCHAR(20)   NULL,
    Problem           NVARCHAR(1000) NULL,
    Solution          NVARCHAR(1000) NULL,
    AnnualSavings     DECIMAL(19,2)  NULL,
    SavingsCurrency   CHAR(3)        NULL,
    AnnualSavingsBRL  DECIMAL(19,2)  NULL,
    LastUpdated       DATETIME2(0)   NULL,
    RefreshedAt       DATETIME2(0)   NOT NULL CONSTRAINT DF_Advisor_RefreshedAt DEFAULT SYSUTCDATETIME()
);
GO

IF OBJECT_ID('finops.IdleResource') IS NULL
CREATE TABLE finops.IdleResource (
    ResourceId        NVARCHAR(450)  NOT NULL CONSTRAINT PK_IdleResource PRIMARY KEY,
    SubscriptionId    NVARCHAR(36)   NOT NULL,
    ResourceGroup     NVARCHAR(90)   NULL,
    ResourceName      NVARCHAR(260)  NULL,
    ResourceType      NVARCHAR(200)  NULL,
    Reason            NVARCHAR(100)  NOT NULL,
    Details           NVARCHAR(1000) NULL,
    RefreshedAt       DATETIME2(0)   NOT NULL CONSTRAINT DF_Idle_RefreshedAt DEFAULT SYSUTCDATETIME()
);
GO

IF OBJECT_ID('finops.TagPolicy') IS NULL
CREATE TABLE finops.TagPolicy (
    TagKey        NVARCHAR(256)  NOT NULL CONSTRAINT PK_TagPolicy PRIMARY KEY,   -- minúsculas
    DisplayName   NVARCHAR(256)  NOT NULL,
    IsRequired    BIT            NOT NULL CONSTRAINT DF_TagPolicy_Req DEFAULT 1,
    Description   NVARCHAR(500)  NULL
);
GO

/* ---------------------------------------------------------------------
   Segurança: mapeamento grupo/usuário do Entra ID -> assinatura
   SubscriptionId = '*' concede todas as assinaturas
   --------------------------------------------------------------------- */
IF OBJECT_ID('sec.AccessGrant') IS NULL
CREATE TABLE sec.AccessGrant (
    GrantId            INT IDENTITY(1,1) CONSTRAINT PK_AccessGrant PRIMARY KEY,
    PrincipalObjectId  NVARCHAR(36)   NOT NULL,
    PrincipalName      NVARCHAR(256)  NULL,
    PrincipalType      NVARCHAR(10)   NOT NULL CONSTRAINT DF_AccessGrant_Type DEFAULT 'Group',
    SubscriptionId     NVARCHAR(36)   NOT NULL,
    AccessRole         NVARCHAR(10)   NOT NULL CONSTRAINT DF_AccessGrant_Role DEFAULT 'Reader',
    CreatedBy          NVARCHAR(256)  NULL,
    CreatedAt          DATETIME2(0)   NOT NULL CONSTRAINT DF_AccessGrant_CreatedAt DEFAULT SYSUTCDATETIME(),
    CONSTRAINT UQ_AccessGrant UNIQUE (PrincipalObjectId, SubscriptionId),
    CONSTRAINT CK_AccessGrant_Type CHECK (PrincipalType IN ('Group','User')),
    CONSTRAINT CK_AccessGrant_Role CHECK (AccessRole IN ('Reader','Admin'))
);
GO

/* Trilha de auditoria de acessos e alterações */
IF OBJECT_ID('sec.AuditLog') IS NULL
CREATE TABLE sec.AuditLog (
    AuditId      BIGINT IDENTITY(1,1) CONSTRAINT PK_AuditLog PRIMARY KEY,
    EventTime    DATETIME2(0)   NOT NULL CONSTRAINT DF_AuditLog_Time DEFAULT SYSUTCDATETIME(),
    UserOid      NVARCHAR(36)   NULL,
    UserName     NVARCHAR(256)  NULL,
    Action       NVARCHAR(100)  NOT NULL,
    Details      NVARCHAR(2000) NULL
);
GO

/* ---------------------------------------------------------------------
   ETL: log de ingestão dos exports
   --------------------------------------------------------------------- */
IF OBJECT_ID('etl.IngestionLog') IS NULL
CREATE TABLE etl.IngestionLog (
    LogId           BIGINT IDENTITY(1,1) CONSTRAINT PK_IngestionLog PRIMARY KEY,
    Source          NVARCHAR(50)   NOT NULL,     -- FocusExport | Advisor | FxRate | Anomaly
    ManifestPath    NVARCHAR(1000) NULL,
    ManifestETag    NVARCHAR(100)  NULL,
    SubscriptionId  NVARCHAR(36)   NULL,
    StartDate       DATE           NULL,
    EndDate         DATE           NULL,
    RunId           NVARCHAR(64)   NULL,
    LoadId          UNIQUEIDENTIFIER NULL,
    RowsRead        BIGINT         NULL,
    RowsLoaded      BIGINT         NULL,
    Status          NVARCHAR(20)   NOT NULL,     -- Running | Succeeded | Failed
    Message         NVARCHAR(4000) NULL,
    StartedAt       DATETIME2(0)   NOT NULL CONSTRAINT DF_IngestionLog_Start DEFAULT SYSUTCDATETIME(),
    FinishedAt      DATETIME2(0)   NULL
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_IngestionLog_Manifest')
    CREATE INDEX IX_IngestionLog_Manifest ON etl.IngestionLog (ManifestPath, ManifestETag) INCLUDE (Status);
GO

/* ---------------------------------------------------------------------
   Outbox de eventos (Newave Core, ADR-012)
   O evento é gravado aqui na MESMA transação do fato (ex.: anomalia nova) e
   enviado depois ao Service Bus próprio pelo publicador (timer).
   Barramento fora do ar atrasa o evento, nunca a operação.
   Payload = envelope CloudEvents 1.0, sem dado sensível.
   --------------------------------------------------------------------- */
IF OBJECT_ID('finops.EventOutbox') IS NULL
CREATE TABLE finops.EventOutbox (
    EventId      UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_EventOutbox PRIMARY KEY,   -- = id do CloudEvent e MessageId no Service Bus
    EventType    NVARCHAR(100)    NOT NULL,                                          -- ex.: custo.anomalia
    Payload      NVARCHAR(MAX)    NOT NULL,
    CreatedAt    DATETIME2(3)     NOT NULL CONSTRAINT DF_EventOutbox_CreatedAt DEFAULT SYSUTCDATETIME(),
    SentAt       DATETIME2(3)     NULL,
    Attempts     INT              NOT NULL CONSTRAINT DF_EventOutbox_Attempts DEFAULT 0,
    LastError    NVARCHAR(1000)   NULL,
    CONSTRAINT CK_EventOutbox_Json CHECK (ISJSON(Payload) = 1)
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_EventOutbox_Pendentes')
    CREATE INDEX IX_EventOutbox_Pendentes ON finops.EventOutbox (CreatedAt) INCLUDE (EventType) WHERE SentAt IS NULL;
GO

/* Configurações do módulo. CoreEventosDesde = dia em que a integração com o Core foi ligada:
   só anomalias desse dia em diante viram evento (as antigas não geram chamados de uma vez).
   Gravado uma única vez, na primeira execução deste script. */
IF OBJECT_ID('finops.ModuleSetting') IS NULL
CREATE TABLE finops.ModuleSetting (
    Name       NVARCHAR(100) NOT NULL CONSTRAINT PK_ModuleSetting PRIMARY KEY,
    Value      NVARCHAR(400) NOT NULL,
    UpdatedAt  DATETIME2(3)  NOT NULL CONSTRAINT DF_ModuleSetting_UpdatedAt DEFAULT SYSUTCDATETIME()
);
GO
IF NOT EXISTS (SELECT 1 FROM finops.ModuleSetting WHERE Name = 'CoreEventosDesde')
    INSERT INTO finops.ModuleSetting (Name, Value) VALUES ('CoreEventosDesde', CONVERT(CHAR(10), CAST(SYSUTCDATETIME() AS DATE), 23));
GO
