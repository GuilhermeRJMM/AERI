# RTD pelo executor local

O fluxo de preparação e envio de Documentos RTD.pdf não depende de Vercel Blob.

1. Salve o PDF definitivo como `Documentos RTD.pdf` na pasta de rede do IN.
2. Selecione esse mesmo arquivo no Analisador RGI. Pode selecionar uma cópia, desde que os bytes sejam idênticos.
3. O navegador envia apenas tamanho e SHA-256. O executor encontra o IN nas raízes autorizadas, verifica o PDF e faz uma cópia privada temporária no perfil Windows que executa a tarefa.
4. Confira devedor, endereço, credor, cartório e ambiente. A confirmação de cada destinatário cria uma intenção persistente de envio. O próximo destinatário não é enviado automaticamente.
5. Acompanhe o resultado no histórico do IN. `AGUARDANDO_EXECUTOR` significa confirmado na fila, não enviado. `ENVIANDO` significa execução iniciada. `INCERTO` exige consulta na Central; nunca é reenviado automaticamente.

## Instalação

- Aplicar a migração `069_rtd_executor_local.sql` pelo mecanismo normal da aplicação.
- Atualizar o executor pelo script `scripts/atualizar_executor.py`, que preserva `.env`, faz backup e verifica o código antes de reiniciar a tarefa.
- Manter o usuário Windows da tarefa com acesso de leitura às pastas dos INs e de escrita no próprio perfil. A cópia fica em `%LOCALAPPDATA%/AnalisadorRGI/rtd-privado`, herdando a proteção do perfil; não compartilhar essa pasta.
- Não são necessárias novas portas locais, serviços HTTP locais ou chaves Blob. Servidor e executor devem compartilhar a chave de integração/cifra já configurada. O worker usa credenciais RTD explícitas do ambiente ou a credencial provisionada e protegida por DPAPI.
- O ambiente de envio continua definido por `AERI_RTD_NOTIFICACAO_AMBIENTE`; ausente, permanece homologação. Nenhum teste precisa notificar a Central real.

## Reaproveitar a chave existente no Vercel

Não é necessário revelar, copiar manualmente nem rotacionar a chave RTD. Depois de publicar e instalar o código:

`python scripts/provisionar_rtd_executor.py --destino "C:/Users/Guilherme.medeiros/AERI-Executor" --ambiente producao --aplicar`

Execute a CLI no mesmo usuário Windows que executa a tarefa. Sem `--aplicar` mostra somente a prévia. A CLI usa a conexão PostgreSQL e o segredo de integração já existentes nessa instalação; não recebe token RTD em argumento. Não reutiliza nem amplia o token do serviço de hashes.

- A autorização tem UUID, desafio aleatório de 256 bits, impressão da pública RSA-3072 e validade de 10 minutos. A chave privada fica apenas em memória da CLI.
- O POST é assinado por HMAC com domínio exclusivo; vincula UUID, desafio e pública aprovada. Aceita somente máquina, Host exato e JSON pequeno. Não retorna token nem envelope por HTTP.
- O backend lê a variável RTD já existente, cifra com AES-GCM, encapsula a AES com RSA-OAEP/SHA-256 e autentica todo o envelope com MAC de resposta separado. A CLI verifica remetente e destinatário antes de decifrar/usar.
- O envelope fica no banco apenas cifrado e tem prazo máximo de consumo de 5 minutos. O consumo é atômico e apaga o envelope; falhas são canceladas pela CLI. Registros abandonados vencidos são limpos no próximo provisionamento. Não existe reenvio automático do POST nem de notificação.
- A CLI valida a chave somente com GET de cartórios na Central. Só depois guarda o token por DPAPI CurrentUser, vinculado ao caminho canônico da instalação e à identidade do banco (sem a senha).
- A credencial protegida fica em `%LOCALAPPDATA%/AnalisadorRGI/rtd-credenciais/<identidade-da-instalacao>/credencial.dpapi`. Instalações distintas não compartilham o cache, mesmo sob o mesmo usuário Windows. Não copiar esse cache para outro cartório/máquina.
- Reinicie a tarefa após provisionar. O worker carrega o cache em memória; `.env` não é alterado. Configuração explícita funcional é preservada, inclusive homologação sem seletor de ambiente.
- Se a chave do provedor for revogada depois, será necessário novo provisionamento com a chave atual do servidor. Não existe garantia de validade eterna da credencial.

Nunca criar um endpoint para revelar a variável, imprimir o token para depuração ou inserir o token em arquivos de código. O histórico registra apenas autorização, liberação, consumo e instalação, sem material secreto.

## Garantias e limites

- PDF de até 25 MiB, sem compressão, assinatura adicional ou regravação. A assinatura existente não é modificada.
- Apenas metadados, dados extraídos cifrados e pedido cifrado ficam no banco; nunca o PDF.
- Preparações expiram em 24 horas; os snapshots locais vencidos são removidos enquanto o executor estiver ativo. Se desligado, serão removidos no próximo ciclo com a rede acessível.
- Chave de operação e impressão da intenção são únicas no PostgreSQL. Dois cliques, abas ou workers não repetem a mesma intenção, mesmo usando outra chave.
- Antes de enviar, o executor verifica novamente usuário ativo/permissão, fase, validade, ambiente, tamanho e hash.
- A fila não promete entrega exatamente uma vez pela Central: sem idempotência externa, queda depois do POST pode deixar resultado incerto. A medida segura é **não repetir** e exigir conferência na Central.
- A rota antiga de envio Blob é bloqueada para impedir que uma aba antiga contorne a nova fila. Atualize a página após a publicação.
- Fechar o formulário não cancela um envio já confirmado. Se houver falha de rede, o registro continua no histórico e a mesma intenção não cria outro pedido.

## Verificação sem notificações reais

Testes unitários com Central simulada e testes PostgreSQL opt-in em schema efêmero exclusivo (`codex_rtd_teste_<uuid>`), removido ao terminar. Nunca executar testes com tabelas operacionais como fixtures.

`AERI_TEST_RTD_LOCAL_DB=1` habilita `tests/test_rtd_local_postgres.py`; a conexão precisa permitir criar/remover o schema exclusivo de teste.
