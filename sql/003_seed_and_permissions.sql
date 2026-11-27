/* =====================================================================
   Dados iniciais e permissões
   Execute conectado como administrador Entra do Azure SQL.
   Substitua os placeholders $(...) (o workflow do GitHub faz isso via sqlcmd -v).
   ===================================================================== */

/* 1) Usuário do banco para a Managed Identity da Function App */
/* WITH SID + TYPE = E dispensa a consulta ao diretório (funciona quando executado por service principal).
   O SID é o client ID (appId) da Managed Identity. */
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = '$(FunctionAppName)')
BEGIN
    DECLARE @sid NVARCHAR(100) = '0x' + CONVERT(NVARCHAR(64), CONVERT(VARBINARY(16), CAST('$(FunctionClientId)' AS UNIQUEIDENTIFIER)), 2);
    DECLARE @sql NVARCHAR(400) = N'CREATE USER [$(FunctionAppName)] WITH SID = ' + @sid + N', TYPE = E';
    EXEC (@sql);
END
GO
ALTER ROLE db_datareader ADD MEMBER [$(FunctionAppName)];
ALTER ROLE db_datawriter ADD MEMBER [$(FunctionAppName)];
GRANT EXECUTE ON SCHEMA::etl TO [$(FunctionAppName)];
GO

/* 2) Políticas de tags obrigatórias (boas práticas de alocação FinOps) */
MERGE finops.TagPolicy AS t
USING (VALUES
    (N'centro-de-custo', N'Centro de custo', 1, N'Centro de custo responsável pelo recurso (chargeback)'),
    (N'ambiente',        N'Ambiente',        1, N'prod, hml, dev, sandbox'),
    (N'aplicacao',       N'Aplicação',       1, N'Sistema/produto ao qual o recurso pertence'),
    (N'owner',           N'Responsável',     1, N'E-mail do responsável técnico')
) AS s (TagKey, DisplayName, IsRequired, Description)
ON t.TagKey = s.TagKey
WHEN NOT MATCHED THEN INSERT (TagKey, DisplayName, IsRequired, Description)
                      VALUES (s.TagKey, s.DisplayName, s.IsRequired, s.Description);
GO

/* 3) Grupo administrador FinOps (vê todas as assinaturas e edita configurações) */
IF '$(AdminGroupObjectId)' <> '' AND NOT EXISTS (SELECT 1 FROM sec.AccessGrant WHERE PrincipalObjectId = '$(AdminGroupObjectId)' AND SubscriptionId = '*')
    INSERT INTO sec.AccessGrant (PrincipalObjectId, PrincipalName, PrincipalType, SubscriptionId, AccessRole, CreatedBy)
    VALUES ('$(AdminGroupObjectId)', 'FinOps Admins', 'Group', '*', 'Admin', 'bootstrap');
GO
