# API Tri7 V2 — ativação gradual

## O que foi integrado

`backend/app/servicos/tri7_v2.py` fornece OAuth client credentials e consultas somente leitura da API Cartório. Não há inclusão de documentos, lançamento de andamentos ou outras escritas. O único POST é a emissão do token.

O modo híbrido é selecionado na fábrica `cliente_tri7()` e preserva o formato esperado pelos consumidores atuais:

| Operação existente | API no modo híbrido | Motivo |
| --- | --- | --- |
| Texto integral da matrícula | V2, `matriculas/{numero}?include=texto` | Contrato normalizado e identidade conferida |
| Texto integral do registro auxiliar | V2, `registros-auxiliares/{numero}?include=texto` | Contrato normalizado e identidade conferida |
| Arquivo do GED e documentos vinculados | Legada | A lista V2 não traz os mesmos metadados de versão e situação. Não misturar identificadores entre servidores |
| Índice de atos usado na conferência | V2, `matriculas/{numero}?include=atos&atos_situacao=todos` | Conferência por código e situação, não pela posição; se houver estado diferente de registrado, consultar o índice inteiro na legada |
| Título no Gerador de Notas e data ausente na preparação da intimação | V2, `protocolos/{numero}?tipo_protocolo=protocolo` | Somente o cabeçalho; data de apresentação não é a data do título e não substitui a data do recibo |
| Protocolo completo / lista de documentos do protocolo | Legada | Preservar campos financeiros, itens, referências e selos já homologados |
| Livro de Protocolos | Legada | Preservar regras de apresentação, registro e situações |
| Catálogo e texto de modelos de minuta | V2, `/v1/tri7/imoveis/minutas` e `/{id}/texto` | Um filtro de ID ou descrição; até 20 páginas de 100, sem resultados parciais. Consultas sem filtro ou com os dois filtros ficam na legada |

Custas e extração direta de Contratos usam `cliente_tri7().com_limites(...)` para manter o provedor com limites próprios (3 e 8 segundos por chamada, respectivamente, uma tentativa). Scripts que instanciam `ClienteTri7(configuracao)` diretamente continuam legados.

## Configurar no backend

Manter todas as variáveis `TRI7_API_*` existentes. Adicionar, como segredos do ambiente do backend:

```dotenv
TRI7_API_PROVIDER=hibrida
TRI7_V2_BASE_URL=https://endereco-da-propria-serventia.example
TRI7_V2_CLIENT_ID=<identificador-fornecido-pela-tri7>
TRI7_V2_CLIENT_SECRET=<segredo-fornecido-pela-tri7>
TRI7_V2_TIMEOUT_SECONDS=20
TRI7_V2_TRANSIENT_ATTEMPTS=3
```

Usar somente o endereço base HTTPS, sem `/health`, `/v1`, query string ou credenciais na URL. Reiniciar o processo após alterar o ambiente: a fábrica mantém um cliente compartilhado por processo. Não há carregamento automático de arquivos locais novos, nem alteração automática do ambiente de produção.

O padrão é `TRI7_API_PROVIDER=legada`. Configurar apenas as credenciais V2 não ativa a migração. Uma configuração híbrida incompleta falha explicitamente; não troca silenciosamente de servidor. Cada serventia precisa de suas próprias duas configurações, credenciais e banco isolado.

Para reverter, definir `TRI7_API_PROVIDER=legada` e reiniciar o processo. Não há alteração de banco, parser, índices ou interface. A troca de API não solicita uma varredura completa.

## Consultas estruturadas adicionais

No modo híbrido, o cliente novo está disponível em `cliente_tri7().v2`. Também pode ser construído explicitamente como `ClienteTri7V2(ConfiguracaoTri7V2.do_ambiente())`.

- `consultar_matricula(numero, incluir=(...), letra=None)` — proprietários, pessoas, ônus, atos, documentos e texto.
- `consultar_registro_auxiliar(numero, incluir=(...), letra=None)` — pessoas, garantias (produto e safra), imóveis, atos, documentos e texto.
- `consultar_transcricao(numero, incluir=(...), letra=None)` — blocos equivalentes à matrícula.
- `consultar_protocolo(numero, incluir=(...), tipo_protocolo="protocolo")` — resposta V2 nativa, sem fingir equivalência ao protocolo completo antigo.
- `listar_protocolos(data_inicio, data_fim, tipo_data="protocolo", tipo_protocolo="protocolo", pagina=1, tamanho_pagina=100)` — uma página explícita por chamada; percorrer todas as páginas conforme `total`.
- `buscar_pessoas(cpf_cnpj, pagina=1, tamanho_pagina=100)` — cadastros do RI por documento completo; pode haver duplicidade cadastral.
- `buscar_documento_ged(documento_id)` — download nativo V2 normalizado, somente para IDs obtidos pelos próprios blocos `documentos` V2. Não passar IDs legados sem homologar a correspondência. O fluxo atual de Contratos permanece inteiramente no GED legado.

Os argumentos após `numero`/datas/documento são nomeados. `include` deve ser lista ou tupla de blocos permitidos; o cliente envia parâmetros repetidos conforme o contrato. Protocolos aceitam intervalo de até 31 dias e páginas de até 500 itens.

Dados estruturados não alteram as regras de titularidade, produto/safra, ônus, cancelamentos ou decisão judicial. Continuar confrontando com a ficha; não confundir cadastro com prova registral. Não foram criadas telas nem endpoints públicos novos.

## Proteções e verificação

- Token opaco somente em memória, renovado por `expires_in` antes de expirar, com trava entre threads.
- Uma renovação após 401; 403 é erro de autorização, não ausência de registro.
- Redirecionamentos bloqueados para não encaminhar credenciais.
- Limite compartilhado de requisições com a API legada; retentativas limitadas a falhas transitórias.
- Logs sem cabeçalhos, consultas, corpos ou números em caminhos dinâmicos.
- Respostas divergentes, texto vazio, páginas inválidas e base64 corrompido produzem erros controlados.
- No modo híbrido, refazer a leitura inteira na legada em falha de rede, HTTP 404/405/422/500/502/503/504 após as tentativas configuradas, texto vazio ou inconsistências previstas nos novos adaptadores. O aviso `tri7_retorno_legada` contém apenas operação, classe do erro e status. Se a legada falhar, o erro é propagado.
- Não usar a legada para contornar falhas de autenticação, 403, 429, configuração inválida, identidade divergente ou respostas estruturalmente inválidas rejeitadas pelo cliente nativo. Não há comparação dupla em produção.

Testes: `python -m unittest tests.test_tri7 tests.test_tri7_v2 -q`. Regressões dos consumidores devem ser executadas no ambiente Python do projeto antes de publicação. Validação ao vivo é somente leitura e não deve guardar fichas, tokens ou dados pessoais em fixtures.

Na amostra de migração, coincidiram cinco fichas, seus 85 atos comparados por código, dois registros auxiliares, nove títulos de protocolo, seis buscas de minuta (uma com 310 resultados) e três textos de minuta. As 26 datas de apresentação de um expediente coincidiram. Isso não comprova equivalência de itens, selos, versões do GED ou outros expedientes. Não migrar esses contratos com base apenas na contagem ou no status HTTP.
