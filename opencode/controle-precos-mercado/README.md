# Controle de Preços de Mercado

Sistema web responsivo para controle e acompanhamento histórico dos preços de produtos comprados em supermercados a partir da importação de NFC-e em PDF (Consulta Resumida SEFAZ/MG, modelo 65).

## Funcionalidades

- **Dashboard**: resumo com total de notas importadas, produtos cadastrados, supermercados e últimas compras registradas.
- **Importar Nota Fiscal**: upload do PDF da NFC-e, leitura automática dos dados do emitente e produtos, sugestão inteligente por similaridade (considerando marca, peso/volume, unidade e variações incompatíveis), tabela de conferência editável, criação rápida de produtos e confirmação transacional.
- **Prevenção de Duplicidade**: bloqueio automático pela chave de acesso de 44 dígitos da NFC-e.
- **Histórico de Produtos**: pesquisa por nome ou descrição da nota, exibição dos **3 últimos preços** em ordem cronológica decrescente, histórico completo e gráfico de evolução do preço unitário.
- **Cadastro de Produtos e Supermercados**: gerenciamento completo, preservação de descrições alternativas aprendidas nas notas e proteção contra exclusão de produtos com histórico.

## Tecnologias

- **Backend**: Node.js (>= 22), Express, Multer, `pdf-parse`
- **Banco de dados**: SQLite nativo (`node:sqlite` localmente) com suporte opcional a Turso (`@libsql/client`) para hospedagem serverless na Vercel
- **Frontend**: HTML5, CSS3, JavaScript puro (responsivo para celular e desktop)

## Instalação e Execução Local

1. Acesse a pasta do projeto:
   ```bash
   cd opencode/controle-precos-mercado
   ```
2. Instale as dependências:
   ```bash
   npm install
   ```
3. Inicie o servidor:
   ```bash
   npm start
   ```
4. Acesse no navegador:
   `http://localhost:3000`

O banco de dados local será criado automaticamente em `data/controle_precos.sqlite`.

## Testes Automatizados

Para executar os testes (executados em banco SQLite temporário e isolado):

```bash
npm test
```

## Hospedagem na Internet (Vercel + Turso)

Para acessar o sistema pelo celular quando estiver no supermercado:

1. Crie um banco gratuito no [Turso](https://turso.tech/) e obtenha `TURSO_DATABASE_URL` e `TURSO_AUTH_TOKEN`.
2. Publique o diretório `opencode/controle-precos-mercado` na **Vercel** (o projeto já inclui `vercel.json` e `api/index.js`).
3. Configure as variáveis de ambiente no painel da Vercel:
   - `TURSO_DATABASE_URL`
   - `TURSO_AUTH_TOKEN`

## Utilização

1. Acesse **Importar Nota Fiscal** e selecione o PDF da Consulta Resumida da NFC-e (SEFAZ/MG).
2. Clique em **Processar PDF**.
3. Na tabela de conferência, verifique as sugestões de associação de cada produto, ajuste ou cadastre novos produtos se necessário.
4. Clique em **CONFIRMAR IMPORTAÇÃO**.
5. Consulte os preços na aba **Histórico de Produtos**.
