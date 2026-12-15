# RUSTUDIO_MCP

> **Créditos**
> - **Rustudio**: criação de **[@GoyDevv](https://github.com/GoyDevv)** — todos os créditos a ele pelo app. Repositório oficial: [GoyDevv/Rustudio-Android](https://github.com/GoyDevv/Rustudio-Android)
> - **Este servidor MCP**: criado por **[@joao00789](https://github.com/joao00789)**, canal no YouTube **[@b13_coringadas](https://youtube.com/@b13_coringadas)**
>
> **Créditos obrigatórios:** se for postar sobre este servidor MCP (vídeo, post, tutorial, o que for), deixe os créditos para o criador: canal no YouTube **[@b13_coringadas](https://youtube.com/@b13_coringadas)** e GitHub **[@joao00789](https://github.com/joao00789)**.

Conecte o **Claude** ao **Rustudio** direto do seu celular Android e crie jogos conversando.

Servidor MCP (Streamable HTTP), sem dependências, que fica na frente do MCP local do Rustudio.

```
Claude ──HTTPS──> túnel (cloudflared) ──> este servidor ──> Rustudio (127.0.0.1:44755)
```

## Requisitos

- Android com [Termux](https://termux.dev) e Node.js 18 ou mais novo
- [Rustudio](https://github.com/GoyDevv/Rustudio-Android) instalado (repositório oficial), com o MCP ligado
- Uma conta no Claude com conectores personalizados

## Instalação (só na primeira vez)

**1.** Baixe o **ZIP do repositório** no celular: neste repositório, toque em **Code → Download ZIP** (ou baixe direto por [este link](https://github.com/joao00789/RUSTUDIO_MCP/archive/refs/heads/main.zip)). O arquivo `RUSTUDIO_MCP-main.zip` vai para a pasta de Downloads.

**2.** No Termux, instale o que precisa e **mande o zip para a home do Termux**, depois descompacte:

```bash
pkg update
pkg install nodejs cloudflared unzip
termux-setup-storage
cp ~/storage/downloads/RUSTUDIO_MCP-main.zip ~/
cd ~
unzip RUSTUDIO_MCP-main.zip
```

> O `termux-setup-storage` só precisa rodar na primeira vez: ele pede permissão para o Termux enxergar a pasta de Downloads do celular. Aceite a permissão.
> Se o nome do zip baixado for outro (ex.: `RUSTUDIO_MCP-main (1).zip`), ajuste o nome no comando `cp`.

## Como usar

**1.** No Rustudio, abra um projeto e toque no ícone do MCP na barra superior para abrir o painel **MCP Studio Bridge**:

![Abrindo o painel MCP no Rustudio](imagens/abrir-painel-mcp.jpg)

**2.** No painel, entre na aba **Settings**:

![Aba Settings do MCP Studio Bridge](imagens/aba-settings.jpg)

**3.** Role até **Bearer Token** e toque em **Copy** para copiar o token (deixe o **Required** ligado):

![Copiando o Bearer Token](imagens/copiar-token.jpg)

> Nas imagens o token aparece mascarado. Nunca mostre nem compartilhe o seu token de verdade: quem tiver ele controla o seu projeto.

**4.** No Termux, inicie o servidor colando o token copiado:

```bash
termux-wake-lock
cd ~/RUSTUDIO_MCP-main
HOST=127.0.0.1 RUSTUDIO_TOKEN=COLE_O_TOKEN node server.mjs
```

**5.** Abra outra sessão do Termux (**New session**) e inicie o túnel:

```bash
cloudflared tunnel --url http://127.0.0.1:8787
```

**6.** No app do **Claude**, adicione o conector. Siga a sequência:

Toque no menu no canto superior esquerdo:

![Abrindo o menu do Claude](imagens/claude-1-menu.jpg)

No menu, toque em **Conectores**:

![Menu do Claude, opção Conectores](imagens/claude-2-conectores.jpg)

Na tela de Conectores, toque no **+** no canto superior direito:

![Tela de Conectores, botão +](imagens/claude-3-mais.jpg)

Toque em **Adicionar conector personalizado**:

![Opção Adicionar conector personalizado](imagens/claude-4-conector-personalizado.jpg)

Em **URL do servidor**, cole o endereço do túnel com a sua chave e toque em **Continuar**:

```
https://SEU-ENDERECO.trycloudflare.com/mcp/SUA_CHAVE
```

![Colando a URL do servidor](imagens/claude-5-url-servidor.jpg)

Confira o nome **Rustudio**, deixe o método de login como **Sem login** e toque em **Adicionar**:

![Confirmando o conector Rustudio](imagens/claude-6-adicionar.jpg)

A chave aparece na tela do servidor no Termux. Para testar, peça ao Claude: “use rustudio_status”.

> O endereço `trycloudflare.com` muda a cada vez que o túnel reinicia. A chave continua a mesma.
> Para um endereço fixo, use um [túnel nomeado](https://developers.cloudflare.com/cloudflare-one/connections/connect-apps) com domínio próprio.

## Configuração

| Variável | Padrão | Para quê |
| --- | --- | --- |
| `RUSTUDIO_TOKEN` | lido do `mcp.json`, se acessível | token do Rustudio |
| `RUSTUDIO_PORT` | porta da janela aberta ou 44755 | porta do MCP do Rustudio |
| `RUSTUDIO_CONFIG` | `~/.config/rustudio/mcp.json` | local do `mcp.json` |
| `PORT` | 8787 | porta deste servidor |
| `HOST` | 0.0.0.0 | use `127.0.0.1` para não expor na rede Wi-Fi |
| `MCP_KEY` | gerada e salva | segredo da URL pública |

Para ver a chave: `node server.mjs --print-config`

## Ferramentas

Todas as do Rustudio (`get_tree`, `run_luau` e outras), mais `rustudio_status`, que informa se o Rustudio está respondendo.

## Problemas comuns

| Problema | Solução |
| --- | --- |
| Token recusado | Copie o token novamente no painel MCP |
| Rustudio não responde | Abra o app, ligue o MCP e tire a restrição de bateria |
| Claude não conecta | Confira se o túnel está rodando e se o endereço é o atual |

## Segurança

- A URL com a chave dá **controle do seu projeto**. Nunca publique nem compartilhe.
- Nunca envie seu token ou chave para o GitHub.
- Cada pessoa deve rodar o próprio servidor, com a própria chave.

## Testes

```bash
node test/selftest.mjs
```

## Créditos

O **Rustudio** é criação de **[@GoyDevv](https://github.com/GoyDevv)** — todos os créditos a ele pelo app. Repositório oficial: [GoyDevv/Rustudio-Android](https://github.com/GoyDevv/Rustudio-Android).

Este servidor MCP foi criado por **[@joao00789](https://github.com/joao00789)**.

Se for postar sobre ele — vídeo, post, tutorial, divulgação, o que for — **deixe os créditos para o criador**:

- Canal no YouTube: **[@b13_coringadas](https://youtube.com/@b13_coringadas)**
- GitHub: **[@joao00789](https://github.com/joao00789)**

## Licença

MIT
