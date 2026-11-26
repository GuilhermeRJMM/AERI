# Envio RTD pelo executor local — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans para executar este plano, com TDD e revisão final do conjunto.

**Goal:** retirar o Blob do fluxo de preparação/envio RTD sem modificar o PDF e sem repetir notificações.

**Architecture:** navegador calcula SHA-256 e tamanho do PDF selecionado; executor encontra `Documentos RTD.pdf` na pasta do IN, verifica os mesmos bytes e guarda cópia privada local. Preparação e envio usam filas PostgreSQL; somente o executor chama a Central após confirmação expressa no formulário. A autorização, usuário, ambiente e intenção são persistidos antes de qualquer chamada de efeito externo.

**Tech Stack:** FastAPI/Pydantic, PostgreSQL/psycopg, worker Python existente, JavaScript nativo e testes pytest/Node.

**Spec:** decisão aprovada pelo usuário neste chat: usar executor local, sem Blob, testar duplicidade e publicar ao terminar. Este documento registra o detalhamento da decisão.

## Restrições

- Não fazer notificações reais, pagamentos ou uploads de teste à Central de produção.
- Preservar permissões, CSRF, auditoria, histórico, confirmação individual e limite de 25 MiB.
- PDF nunca fica no banco nem em armazenamento público; somente hashes/metadados e dados necessários cifrados.
- Somente arquivo da pasta permitida do IN, com tamanho e SHA-256 idênticos ao selecionado. Sem portas novas na máquina.
- Informar claramente quando o PDF precisa ser salvo na pasta do IN acessível ao executor; não inferir caminho do computador pelo nome.
- Resultado incerto ou processo interrompido depois do início do envio não é retomado automaticamente.
- Mesmo clique/chave/intenção concorrente não cria outra notificação; alteração de usuário/permissão/fase cancela trabalho não iniciado.
- Não incluir arquivos não rastreados preexistentes no commit.

## Foco de revisão

1. Dois workers/requisições concorrentes para o mesmo envio.
2. Queda entre chamada à Central e gravação da resposta.
3. PDF alterado, pasta ambígua, link simbólico ou arquivo de outro IN.
4. Resposta perdida, janela fechada e tentativa repetida com nova chave.
5. Executor ausente, usuário revogado, job expirado e ambiente divergente.

## Tarefa 1 — arquivo local e migração

- [x] Teste falhando para validação de bytes/tamanho/hash, localização restrita e cópia local intacta, inclusive PDF de 25 MiB.
- [x] Implementar `backend/app/servicos/rtd_arquivos_locais.py` com snapshot verificado e limpeza restrita.
- [x] Criar migração `069_rtd_executor_local.sql`: preparação local, intenção única, payload cifrado, estados e leases.
- [x] Executar os testes novos e regressões de upload/RTD.

## Tarefa 2 — fila, autorização e execução

- [x] Testes falhando para preparação, fila idempotente, autorização por usuário/IN e concorrência/fencing.
- [x] Implementar rotas JSON pequenas e serviço de fila/worker, reaproveitando cliente e vinculação existentes.
- [x] Não reenviar estado de resultado incerto; persistir início irreversível antes da Central.
- [x] Integrar thread própria ao executor e pacote de atualização; validar configuração sem imprimir credenciais.
- [x] Exercitar sucesso, recusa, timeout, morte/reinício, arquivo alterado e resposta perdida com Central simulada.

## Tarefa 3 — interface, verificação e publicação

- [x] Testes frontend falhando para cálculo de hash, polling, repetição segura e independência do Blob.
- [x] Trocar upload Blob por preparação local, confirmação e acompanhamento de job; preservar formulário e sequência de destinatários.
- [x] Documentar pasta do IN, configuração, atualização e retomada segura.
- [x] Verificar backend/Node, migração isolada e interface; revisão final e um passe de correções, se necessário.
- [x] Commit somente do escopo, atualizar executor com backup e publicar; verificar versão/saúde sem disparar notificações reais.

## Registro de execução

- Baseline: 54 testes RTD/upload passaram, com 9 subtestes. Checkout já é worktree isolada, branch `publicar-protocolo-notas`, base `1c3fd34`, igual ao main remoto.
- Decisão: manter a seleção de arquivo e comparar seu hash com a pasta do IN. Sem serviço HTTP local, CORS adicional ou transmissão do arquivo pelo browser à Vercel.
- Verificação intermediária: 69 testes RTD passaram, 9 subtestes; 1 skip (link simbólico sem privilégio Windows). Testes Node de hash/polling e frontend passaram.
- PostgreSQL: 8 testes em schemas efêmeros `codex_rtd_teste_<uuid>`, criados e removidos exclusivamente para os testes. Dois workers/dois cliques, sucesso, resposta perdida após aceite e cancelamentos verificados; nenhuma notificação real.
- Ruling: manter a impressão da intenção permanentemente, inclusive em falha/recusa — conservador contra repetição com UUID novo; uma intenção igual exige conferência/intervenção em vez de reenvio cego.
- Ruling: a rota legada de envio foi bloqueada via dependência HTTP — abas antigas não podem contornar a fila; precisam atualizar a página. O corpo antigo permanece para regressão e rollback.
- Ruling: a qualificação de resultados é retomada manualmente, sem repetir trabalhos ENVIANDO/INCERTO após falha; sem idempotência da Central não existe garantia honesta de entrega externa exatamente uma vez.
- Correção descoberta RED→GREEN no teste PostgreSQL de entrega completa: commit do arquivo ocorria após devolver a conexão. Commit movido para dentro do contexto, permitindo chegar à criação e persistir a confirmação.
- Revisão final independente concluída por `revisao_rtd_local`: três achados importantes. Corrigidos em um passe, cada um reproduzido em teste PostgreSQL RED→GREEN: chave reutilizada com pedido diferente retorna 409; autorização relida depois do I/O; estado/autoridade relidos com lock mantido durante o POST, impedindo despacho após watchdog INCERTO.
- Verificação final parcial da instalação: falta AERI_RTD_TOKEN e ambiente no executor. No Vercel AERI_RTD_TOKEN é Secret, sem Reveal e com Copy to Clipboard desativado. Nenhuma configuração alterada; instalação/publicação aguardam chave no .env local. Pergunta enviada ao responsável para configuração local sem exposição no chat.
- Segurança operacional adicional RED→GREEN: executor sem chave não anuncia capacidade nem consome/cancela trabalhos. Testes finais: 159 aprovados, 9 subtestes, 1 skip Windows; 11 testes PostgreSQL efêmeros aprovados. Node aprovado. Interface sintética em Chrome 1440/390px sem erros de runtime; seleção → executor offline → leitura pronta → confirmação ainda não marcada, sem notificações reais.
- Ruling: não publicar nem substituir o executor sem sua configuração RTD — isso deixaria usuários com intenções que não poderiam ser processadas. Custo: publicação aguarda configuração da chave original que o Vercel não permite recuperar.
- Verificação conjunta final: 170 testes aprovados, 9 subtestes, 1 skip (permissão de symlink no Windows); testes Node aprovados; rotas novas sem sessão retornam 401/403; git diff --check limpo.
- Responsável informou não possuir mais o token original. Orientado a solicitar novo token à Central RTD e coordenar eventual revogação do anterior; não feita rotação, alteração de ambiente, instalação nem publicação.
- Resolução posterior autorizada: reaproveitar o token do Vercel por provisionamento cifrado, autenticado, temporário e de uso único. Concluído conforme `2026-11-26-rtd-provisionamento-seguro.md`, sem solicitar/rotacionar token. Fluxo RTD local publicado junto ao commit `5568eab`; executor atualizado e ativo. 193 testes finais aprovados; GET real na Central validado, sem notificação real.
