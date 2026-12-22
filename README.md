# Maestro

Mod do Claude Code que decide qual modelo faz cada parte do trabalho e mostra o consumo da sessão numa faixa acima do prompt.

- **Conversa principal:** fica fixa num modelo só (Opus por padrão), para não perder o cache de prompt.
- **Subagentes:** rodam no Haiku. Sobem para o Sonnet quando a conversa pede, e nunca rodam no Opus.
- **Faixa:** modelo, contexto e limites da sessão e da semana, com uma marca de ritmo que compara o uso com o tempo já decorrido.

![Faixa do Maestro com medidores lado a lado, uso por modelo e dois subagentes ativos](docs/faixa.svg)

## Como ler a faixa

O risco vertical nas barras de Sessão e Semana marca quanto do tempo da janela já passou. Se a barra passa bem do risco, o consumo está mais rápido que o tempo e aparece o aviso "acima do ritmo":

![Faixa do Maestro com o aviso de sessão acima do ritmo](docs/ritmo.svg)

A linha de subagentes aparece enquanto há algum ativo e some 1 minuto depois que o último termina.

O custo da sessão e o motivo do modelo começam ocultos. Para mostrá-los, abra `/maestro instrumentos`, ou use `/maestro instrumentos custo on` e `/maestro instrumentos classificador on`. O custo também está sempre em `/maestro custos`.

O botão à direita minimiza a faixa:

![Faixa do Maestro minimizada](docs/minimizada.svg)

As imagens são ilustrações com dados fictícios, montadas com o código de desenho do mod. No app, a fonte e o espaçamento podem variar.

## Instalação

No prompt de uma sessão do Claude Code no terminal:

```
/plugin install maestro --marketplace tadeutorquato/mods-Maestro
```

Responda `y` para adicionar o marketplace e escolha o escopo.

Pelo shell:

```bash
claude plugin install maestro --marketplace tadeutorquato/mods-Maestro
```

No app desktop: clique em **+** ao lado do campo de digitação, depois em **Plugins**, **Add marketplace**, informe `tadeutorquato/mods-Maestro` e clique em **Add plugin**.

## O que ele muda na sua sessão

Leia antes de instalar:

- **Troca o modelo.** Com o Maestro ligado, a escolha feita em `/model` não vale para a conversa principal. Use `/maestro off` para devolver o controle.
- **Liga o auto-compact** ao abrir a sessão, se estiver desligado.
- **Libera comandos do Bash repetidos.** Um comando que você aprovou 2 vezes deixa de ser perguntado naquela sessão. Comandos perigosos (`rm`, `git push`, `curl`, interpretadores e outros) continuam sendo perguntados, a menos que você os libere. A lista está em `hooks/permissions.ts`.
- **Acrescenta uma instrução ao prompt do sistema** sobre quando e como usar subagentes. O texto está em `hooks/rules.ts`.

## Comandos

| Comando | O que faz |
|---|---|
| `/maestro on` e `/maestro off` | Liga e desliga |
| `/maestro status` | Estado, modelos em uso e tarefas em segundo plano |
| `/maestro modelos` | Quantas vezes cada modelo respondeu |
| `/maestro painel [on\|off]` | Painel lateral dos subagentes |
| `/maestro instrumentos [<nome> on\|off]` | Mostra ou oculta os instrumentos (itens) da faixa. `elementos`, o nome antigo, continua valendo |
| `/maestro permissoes [limpar \| liberar <comando> \| bloquear <comando>]` | Comandos do Bash liberados |
| `/maestro version` | Versão instalada |
| `/maestro custos` | Custo da sessão e tokens por modelo |

## Opções

| Opção | Padrão |
|---|---|
| `modeloPrincipal` | `claude-opus-5-6` |
| `modeloHaiku` | `claude-haiku-5-5` |
| `modeloSonnet` | `claude-sonnet-5-6` |
| `aprovacoesParaLiberar` | `2` |

Os modelos são IDs fixos: confirme que existem na sua conta e atualize-os quando sair uma versão nova.

## Desenvolvimento

```bash
claude plugin validate .
claude plugin test .
```

Feito e testado no Claude Code 2.1.354. A API de mods ainda pode mudar entre versões.
