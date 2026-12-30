# HUNTER — Central de Benefícios Gratuitos

Catálogo de APIs, créditos de IA, GPU, nuvem e ferramentas grátis que prioriza o que dá para resgatar do Brasil, sem cartão e sem renovação surpresa. Só entra oferta com fonte oficial conferida; nota **S/A/B/C** pelo valor real depois das condições, não pelo marketing.

Publicado em **https://italogustavos.github.io/api-hunter/**.

## Rodar local

```bash
python -m http.server 8765 --bind 127.0.0.1
# abra http://127.0.0.1:8765
```

O site é estático (sem build, sem dependências). `app.js` busca `data/benefits.json`, `data/profile.json` e `data/runs.json`, então precisa de HTTP (`file://` não funciona).

## Verificação e patrulha

```bash
node scripts/patrol.mjs --json           # valida catálogo, arquiva vencidos e devolve alertas
node scripts/patrol.mjs --seed           # marca os S atuais como já vistos (não alerta)
node --test tests/patrol.test.mjs        # testes do guard de alertas
```

A patrulha recebe leads de busca com `--leads-b64 <base64>` ou `--leads-file <json>`; eles ficam em `.patrol-leads.json` (gitignored) aguardando verificação manual na fonte oficial. Lead nunca vira card sozinho.

Alertas (máximo 5 por rodada, com deduplicação em `.patrol-state.json`):

- benefício nota **S** novo;
- vencimento importante em até ~24 h (`expiresAt` do card ou `trackedTrials` do perfil);
- risco de cobrança/renovação automática em `trackedTrials`.

Sem alerta, a patrulha fica silenciosa. `--publish` só faz commit/push quando arquiva algum item vencido.

## Automação local

Cron do OpenCode: `0 9,15,21 * * *` (`America/Sao_Paulo`). A cada rodada, uma ação `code` faz três buscas no Keenable em um dos ciclos (X/Reddit/GitHub → LINUX DO/V2EX/site aberto → PT/ZH/EN), lê o catálogo publicado no Pages e guarda no próprio estado da automação os leads encontrados, os S já vistos e os alertas já enviados. Só manda mensagem ao chat se houver alerta. Falha total da busca ou do catálogo avisa no máximo uma vez por dia. A automação não altera o repositório; o `patrol.mjs` local continua disponível para validar, arquivar vencidos e publicar quando rodado manualmente.

## Perfil e acompanhamento

`data/profile.json` guarda país, contas já configuradas no 9router (sem chaves/cookies) e `trackedTrials`. Para avisar de vencimento/renovação de um teste que você ativou, acrescente em `trackedTrials`:

```json
{
  "id": "meu-trial",
  "label": "Nome do serviço",
  "benefitId": "aws-free-plan",
  "activatedAt": "2026-12-27",
  "expiresAt": "2026-12-30T23:59:59-03:00",
  "autoRenews": true,
  "note": "cancela antes de renovar"
}
```

`benefitId` é opcional; `autoRenews` é obrigatório (booleano).

## Dados do card

Cada item de `data/benefits.json` traz benefício exato, valor (ou `"Não verificado"`), nota + motivo, condições, link oficial, evidências com data de conferência, prazos, e alertas estruturados de cartão, renovação, identidade, região, usuário novo e dados. Faixas: **S ≥ 85**, **A 70–84**, **B 55–69**, **C < 55**.

## Runs do Pingu

`data/runs.json` guarda o histórico das execuções da automação (mais recente primeiro) exibido na seção **Runs** do site: número da run, patrulha, data, status, resumo, ofertas encontradas (com `benefitId`, nota, score e fonte) e descartados/não confirmados. Cada rodada concluída acrescenta sua própria entrada; rodadas falhas entram só com resumo/erro. O `patrol.mjs` valida o arquivo quando existe.

## Privacidade e limites

- Nada de login, cadastro, pagamento, assinatura ou resgate é feito pelo HUNTER.
- O site não envia dados para servidores: favoritos, "resgatado" e contagem local ficam só no `localStorage` do navegador.
- Nenhuma chave, cookie ou token vai para o site ou para o repositório.
- Publicado via GitHub Pages neste repositório.
