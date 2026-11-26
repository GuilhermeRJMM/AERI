-- Autorização pontual criada pelo operador local; nunca armazena token em claro.
CREATE TABLE IF NOT EXISTS rtd_provisionamentos_aeri (
    id UUID PRIMARY KEY,
    maquina VARCHAR(120) NOT NULL,
    chave_publica TEXT NOT NULL CHECK (length(chave_publica)<=1500),
    impressao_publica CHAR(64) NOT NULL CHECK (impressao_publica ~ '^[a-f0-9]{64}$'),
    desafio_hash CHAR(64) NOT NULL CHECK (desafio_hash ~ '^[a-f0-9]{64}$'),
    ambiente VARCHAR(16) NOT NULL CHECK (ambiente IN ('producao','homologacao')),
    estado VARCHAR(16) NOT NULL DEFAULT 'AUTORIZADO'
        CHECK (estado IN ('AUTORIZADO','LIBERADO','CONSUMIDO','EXPIRADO','CANCELADO')),
    criado_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    expira_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()+INTERVAL '10 minutes',
    envelope JSONB,
    envelope_expira_em TIMESTAMPTZ,
    consumido_em TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_rtd_provisionamento_expira ON rtd_provisionamentos_aeri(expira_em);
