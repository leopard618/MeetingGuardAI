# WhatsApp templates in Portuguese, French and German: submission sheet

Generated from `functions/src/whatsapp/templates.ts`; the texts below are exactly what the server sends. Do not change any wording while pasting: if Meta asks for a change, send the reason to Dusko first.

21 additions: the 7 existing template names, each with 3 new languages. The English and Spanish versions stay as they are.

## How to add a language to an existing template

1. Open WhatsApp Manager, Message templates: https://business.facebook.com/latest/whatsapp_manager/message_templates (the WhatsApp account with the bot number).
2. Click the template name (for example `mg_daily_agenda_v1`), then "Add language" (or "Manage languages").
3. Pick the language exactly as listed: "Portuguese (BR)", "French", "German". Not "Portuguese (POR)": the server sends `pt_BR`.
4. Header: Text. Paste the header.
5. Body: paste the body, line breaks included. Enter each sample value from the table.
6. Footer: paste the footer (the welcome template has none).
7. Buttons: Quick reply, in the order shown. The order matters (the code reads the button by its position).
8. Message validity period, if the page offers it: the value in the template heading. If it does not offer it, leave it: the server accepts an empty validity.
9. Submit. Repeat for the next language, then the next template.

After review, every row must show Active AND Category Utility. If any shows Marketing or Rejected, send Dusko a screenshot before changing anything (the English follow-up v1 went to Marketing, which is why it is now v2).

## `mg_daily_agenda_v1` (validity 6 hours)

### Portuguese (BR) (`pt_BR`)

Header:

```text
Seu dia
```

Body:

```text
Esta é sua agenda de hoje no Meeting Guard AI: {{1}}. Tarefas: {{2}}.

Toque em "Ver meu dia" para ver a lista completa com horários e locais.
```

Samples:

- {{1}}: `3 reuniões, a primeira às 9:30 (Revisão semanal)`
- {{2}}: `2 para hoje e 1 atrasada`

Footer: `Responda STOP para desativar estas mensagens.`

Buttons: 1. `Ver meu dia`

### French (`fr`)

Header:

```text
Votre agenda du jour
```

Body:

```text
Votre agenda Meeting Guard AI pour aujourd'hui: {{1}}. Tâches: {{2}}.

Vous recevez ce message car vous avez activé l'agenda quotidien. Touchez "Voir ma journée" pour la liste complète avec les heures et les lieux.
```

Samples:

- {{1}}: `3 réunions, la première à 9:30 (Point hebdomadaire)`
- {{2}}: `2 pour aujourd'hui et 1 en retard`

Footer: `Répondez STOP pour désactiver ces messages.`

Buttons: 1. `Voir ma journée`

### German (`de`)

Header:

```text
Ihre Agenda für heute
```

Body:

```text
Ihre Meeting Guard AI Agenda für heute: {{1}}. Aufgaben: {{2}}.

Sie erhalten diese Nachricht, weil Sie die tägliche Agenda eingeschaltet haben. Tippen Sie auf "Mein Tag", um die vollständige Liste mit Zeiten und Orten zu sehen.
```

Samples:

- {{1}}: `3 Meetings, das erste um 9:30 (Wöchentliches Update)`
- {{2}}: `2 für heute und 1 überfällig`

Footer: `Antworten Sie STOP, um diese Nachrichten abzuschalten.`

Buttons: 1. `Mein Tag`

## `mg_debrief_prompt_v1` (validity 3 hours)

### Portuguese (BR) (`pt_BR`)

Header:

```text
Como foi?
```

Body:

```text
Sua reunião "{{1}}" terminou. Quer anotar o que foi combinado?

Toque em "Resumo" e me diga quem faz o quê e até quando. Eu transformo isso em tarefas para você confirmar.
```

Samples:

- {{1}}: `Reunião semanal com a Urpayroll`

Footer: `Responda STOP para desativar estas mensagens.`

Buttons: 1. `Resumo`  2. `Agora não`

### French (`fr`)

Header:

```text
Comment ça s'est passé?
```

Body:

```text
Votre réunion "{{1}}" est terminée. Voulez-vous noter ce qui a été convenu?

Touchez "Compte rendu" et dites-moi qui fait quoi, et pour quand. J'en ferai des tâches à confirmer.
```

Samples:

- {{1}}: `Point hebdomadaire avec Urpayroll`

Footer: `Répondez STOP pour désactiver ces messages.`

Buttons: 1. `Compte rendu`  2. `Pas cette fois`

### German (`de`)

Header:

```text
Wie ist es gelaufen?
```

Body:

```text
Ihr Meeting "{{1}}" ist zu Ende. Möchten Sie festhalten, was vereinbart wurde?

Tippen Sie auf "Nachbesprechung" und sagen Sie mir, wer was bis wann macht. Ich mache daraus Aufgaben zum Bestätigen.
```

Samples:

- {{1}}: `Wöchentliches Meeting mit Urpayroll`

Footer: `Antworten Sie STOP, um diese Nachrichten abzuschalten.`

Buttons: 1. `Nachbesprechung`  2. `Diesmal nicht`

## `mg_meeting_confirmation_v1` (validity 12 hours)

### Portuguese (BR) (`pt_BR`)

Header:

```text
Reunião salva
```

Body:

```text
O Meeting Guard AI salvou sua reunião "{{1}}" para {{2}}.

Toque em "Detalhes" para vê-la aqui, ou abra o app para alterá-la.
```

Samples:

- {{1}}: `Ligação com a Ana`
- {{2}}: `sex, 13 de nov às 10:00`

Footer: `Responda STOP para desativar estas mensagens.`

Buttons: 1. `Detalhes`

### French (`fr`)

Header:

```text
Réunion enregistrée
```

Body:

```text
Meeting Guard AI a enregistré votre réunion "{{1}}" pour {{2}}.

Touchez "Détails" pour la voir ici, ou ouvrez l'application pour la modifier.
```

Samples:

- {{1}}: `Appel avec Ana`
- {{2}}: `ven. 13 nov. à 10:00`

Footer: `Répondez STOP pour désactiver ces messages.`

Buttons: 1. `Détails`

### German (`de`)

Header:

```text
Meeting gespeichert
```

Body:

```text
Meeting Guard AI hat Ihr Meeting "{{1}}" für {{2}} gespeichert.

Tippen Sie auf "Details", um es hier zu sehen, oder öffnen Sie die App, um es zu ändern.
```

Samples:

- {{1}}: `Anruf mit Ana`
- {{2}}: `Fr., 13. Nov. um 10:00`

Footer: `Antworten Sie STOP, um diese Nachrichten abzuschalten.`

Buttons: 1. `Details`

## `mg_commitments_ready_v1` (validity 12 hours)

### Portuguese (BR) (`pt_BR`)

Header:

```text
Compromissos para revisar
```

Body:

```text
O resumo do seu assistente de anotações sobre "{{1}}" do dia {{2}} foi arquivado no Meeting Guard AI. Ele traz compromissos que você pode transformar em tarefas.

Toque em "Compromissos" ou escreva compromissos para revisá-los. Nada é adicionado até você responder.
```

Samples:

- {{1}}: `Reunião semanal da Urpayroll`
- {{2}}: `16 de out`

Footer: `Responda STOP para desativar estas mensagens.`

Buttons: 1. `Compromissos`

### French (`fr`)

Header:

```text
Engagements à examiner
```

Body:

```text
Le compte rendu de votre outil de prise de notes pour "{{1}}" du {{2}} est classé dans Meeting Guard AI. Il contient des engagements que vous pouvez transformer en tâches.

Touchez "Engagements" ou écrivez engagements pour les examiner. Rien n'est ajouté avant votre réponse.
```

Samples:

- {{1}}: `Point hebdomadaire Urpayroll`
- {{2}}: `16 oct.`

Footer: `Répondez STOP pour désactiver ces messages.`

Buttons: 1. `Engagements`

### German (`de`)

Header:

```text
Zusagen zur Prüfung
```

Body:

```text
Die Zusammenfassung Ihres Notiz-Assistenten zu "{{1}}" vom {{2}} ist in Meeting Guard AI abgelegt. Sie enthält Zusagen, die Sie in Aufgaben umwandeln können.

Tippen Sie auf "Zusagen" oder schreiben Sie Zusagen, um sie zu prüfen. Es wird nichts hinzugefügt, bevor Sie antworten.
```

Samples:

- {{1}}: `Wöchentliches Urpayroll-Meeting`
- {{2}}: `16. Okt.`

Footer: `Antworten Sie STOP, um diese Nachrichten abzuschalten.`

Buttons: 1. `Zusagen`

## `mg_task_reminder_v1` (validity 1 hour)

### Portuguese (BR) (`pt_BR`)

Header:

```text
Lembrete de tarefa
```

Body:

```text
Lembrete do Meeting Guard AI: sua tarefa "{{1}}", para {{2}}.

Toque em "Marcar como feita" quando terminar, ou em "Lembrar em 1 hora".
```

Samples:

- {{1}}: `Enviar a proposta assinada para a Ana`
- {{2}}: `hoje às 16:00`

Footer: `Responda STOP para desativar estas mensagens.`

Buttons: 1. `Marcar como feita`  2. `Lembrar em 1 hora`

### French (`fr`)

Header:

```text
Rappel de tâche
```

Body:

```text
Rappel de Meeting Guard AI: votre tâche "{{1}}", prévue {{2}}.

Touchez "Marquer terminée" quand elle est finie, ou "Rappel dans 1 heure".
```

Samples:

- {{1}}: `Envoyer la proposition signée à Ana`
- {{2}}: `aujourd'hui à 16:00`

Footer: `Répondez STOP pour désactiver ces messages.`

Buttons: 1. `Marquer terminée`  2. `Rappel dans 1 heure`

### German (`de`)

Header:

```text
Aufgabenerinnerung
```

Body:

```text
Erinnerung von Meeting Guard AI: Ihre Aufgabe "{{1}}", fällig {{2}}.

Tippen Sie auf "Erledigt", wenn sie fertig ist, oder auf "In 1 Stunde erinnern".
```

Samples:

- {{1}}: `Das unterschriebene Angebot an Ana senden`
- {{2}}: `heute um 16:00`

Footer: `Antworten Sie STOP, um diese Nachrichten abzuschalten.`

Buttons: 1. `Erledigt`  2. `In 1 Stunde erinnern`

## `mg_followup_reminder_v2` (validity 1 hour)

### Portuguese (BR) (`pt_BR`)

Header:

```text
Lembrete de acompanhamento
```

Body:

```text
Lembrete do Meeting Guard AI: sua tarefa de acompanhamento com {{1}}, "{{2}}", para {{3}}.

Toque em "Marcar como feita" quando terminar, ou em "Lembrar em 1 hora".
```

Samples:

- {{1}}: `Cristina Reyes`
- {{2}}: `Confirmar a data de lançamento`
- {{3}}: `hoje às 9:00`

Footer: `Responda STOP para desativar estas mensagens.`

Buttons: 1. `Marcar como feita`  2. `Lembrar em 1 hora`

### French (`fr`)

Header:

```text
Rappel de suivi
```

Body:

```text
Rappel de Meeting Guard AI: votre tâche de suivi avec {{1}}, "{{2}}", prévue {{3}}.

Touchez "Marquer terminée" quand elle est finie, ou "Rappel dans 1 heure".
```

Samples:

- {{1}}: `Cristina Reyes`
- {{2}}: `Confirmer la date de lancement`
- {{3}}: `aujourd'hui à 9:00`

Footer: `Répondez STOP pour désactiver ces messages.`

Buttons: 1. `Marquer terminée`  2. `Rappel dans 1 heure`

### German (`de`)

Header:

```text
Follow-up-Erinnerung
```

Body:

```text
Erinnerung von Meeting Guard AI: Ihre Follow-up-Aufgabe mit {{1}}, "{{2}}", fällig {{3}}.

Tippen Sie auf "Erledigt", wenn sie fertig ist, oder auf "In 1 Stunde erinnern".
```

Samples:

- {{1}}: `Cristina Reyes`
- {{2}}: `Das Startdatum bestätigen`
- {{3}}: `heute um 9:00`

Footer: `Antworten Sie STOP, um diese Nachrichten abzuschalten.`

Buttons: 1. `Erledigt`  2. `In 1 Stunde erinnern`

## `mg_optin_welcome_v1` (validity 12 hours)

### Portuguese (BR) (`pt_BR`)

Header:

```text
Mensagens do WhatsApp ativadas
```

Body:

```text
Você ativou as mensagens de WhatsApp do Meeting Guard AI para {{1}}.

Você pode alterá-las quando quiser no app, em Configurações > Integrações > Assistente do WhatsApp. Responda STOP aqui para desativar todas.
```

Samples:

- {{1}}: `sua agenda diária às 8:00 e os lembretes de tarefas`

Footer: (none)

Buttons: (none)

### French (`fr`)

Header:

```text
Messages WhatsApp activés
```

Body:

```text
Vous avez activé les messages WhatsApp de Meeting Guard AI pour {{1}}.

Vous pouvez les modifier à tout moment dans l'application, dans Paramètres > Intégrations > Assistant WhatsApp. Répondez STOP ici pour tous les désactiver.
```

Samples:

- {{1}}: `votre agenda quotidien à 8:00 et les rappels de tâches`

Footer: (none)

Buttons: (none)

### German (`de`)

Header:

```text
WhatsApp-Nachrichten sind an
```

Body:

```text
Sie haben WhatsApp-Nachrichten von Meeting Guard AI für {{1}} eingeschaltet.

Sie können sie jederzeit in der App ändern, unter Einstellungen > Integrationen > WhatsApp-Assistent. Antworten Sie hier STOP, um alle abzuschalten.
```

Samples:

- {{1}}: `Ihre tägliche Agenda um 8:00 und Aufgabenerinnerungen`

Footer: (none)

Buttons: (none)
