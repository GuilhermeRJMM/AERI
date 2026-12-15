# Tratativa prévia no Gerador de Notas

Origem: alterações de 14/12/2026 no [Criador de Notas](https://github.com/dudufamilia2005-cmd/Criador-de-Notas/compare/c4c85dc...124049c).

- O escrevente vê o aviso para tentar o contato. Se a nota continuar necessária, preenche o rascunho e usa **Autorizar com senha**. A prévia do resumo, a nota e o DOCX só são liberados após a confirmação.
- A nova autorização é feita na tela do escrevente por supervisor, substituto ou administrador com conta ativa, acesso ao gerador e senha local definitiva do Analisador RGI. Se a conta já usa autenticador, também é necessário informar o código. Conta exclusiva do Sync HUB não tem uma senha do Analisador.
- A autorização dura 20 minutos e fica vinculada ao escrevente, ao protocolo, ao conteúdo do rascunho e às pendências restritas. Editar o rascunho volta a bloquear a tela. Não é criada sessão para o supervisor. O banco guarda a impressão do rascunho; não guarda o texto completo, a senha, o código ou o DOCX.
- A aba **Tratativa prévia** permanece para configurar as pendências. A fila e suas rotas foram retiradas. O histórico antigo é preservado, mas não libera a emissão no novo fluxo. No início, **Requerimento não apresentado** é a única pendência sujeita à regra.
- A operação exige CSRF, limita falhas por escrevente e por conta da supervisão, e registra quem autorizou. Segue o princípio de autorização vinculada à transação, conforme a [orientação da OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Transaction_Authorization_Cheat_Sheet.html). A liberação operacional não equivale a revisão jurídica.
- A pendência **Requerimento com dado incorreto** tem resumo próprio e mantém a indicação de revisão jurídica pendente. As fundamentações existentes não foram substituídas.
- A comparação também encontrou quatro modelos anteriores, de setembro, sobre cédulas e desmembramento. Eles ficaram fora da entrega inicial e são tratados na [revisão específica](revisao-notas-cedulas-desmembramento-2026-12-14.md).

A migração já existente `071_notas_tratativa.sql` cria as tabelas. A troca da fila pela confirmação de senha não requer nova migração nem variável de ambiente.
