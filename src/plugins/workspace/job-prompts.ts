import { fillPrompt } from "@/lib/prompts";

/**
 * The rules a ticket's agents work by — the implementer (and its rounds from the chat), the planner, the checkers, the steps after the
 * merge — as prompt pages (System → Prompts → Agents board): what goes wrong in how they work is changed there, not in Zeff's code.
 * What the code reads back out of an agent's answer (the verdict's exact words, „Testlink:“, „Zugang fehlt/falsch:“, the field it
 * writes) stays in the code beside these rules, so a changed page can't break the board. {{row}} and the like are filled in; the
 * pieces several rules share ({{environment}}, {{checks}}) are pages of their own, filled in where a rule names them.
 */

/** How an agent sets up what a worktree lacks (packages, the local dev system on the main checkout) instead of asking for it. */
export const WORKER_ENVIRONMENT =
  "Die Prüfumgebung richtest du selbst ein, statt danach zu fragen. Dein Ordner ist meist ein Git-Worktree: Was git nicht verwaltet (vendor, node_modules, .env, Build-Ausgaben), fehlt dort — installier es (composer install, npm ci) oder verlinke es aus dem Hauptcheckout (erster Eintrag von `git worktree list`). Hängt das lokale Entwicklungssystem (z. B. DDEV) am Hauptcheckout und ist der sauber (`git status --porcelain` leer), darfst du dort deinen Feature-Branch auschecken: `git checkout --detach <feature-branch>` (der Branch selbst ist in deinem Worktree belegt) — merk dir vorher, was dort ausgecheckt war, und stell es am Ende wieder her; committe dort nichts. Hat der Hauptcheckout eigene Änderungen, fass ihn nicht an. Frag erst, wenn das alles nicht geht (ein Zugang fehlt, ein Dienst läuft nicht und lässt sich nicht starten) — und nenn dann, was du versucht hast.";

/** The implementer's line on an approved plan's steps (todos on the ticket) — {{todos}}: their refs. */
export const JOB_PLAN_STEPS =
  "Jeder Schritt steht als Todo am Ticket ({{todos}}). Hak jeden ab, sobald er erledigt ist: complete_todo mit todo und tick: true — ohne tick ist er nur gemeldet, bleibt offen und zählt auf der Karte nicht als erledigt. Entfällt ein Schritt oder schaffst du ihn nicht, lässt du ihn offen und nennst ihn mit Grund im Ergebnis unter „## Offen“. Die Prüfer nach dir bekommen die Schritte mit ihrem Stand und prüfen jeden, der nicht abgehakt ist.";

/** A later round of the implementer (another round from the start, sent back, an answer): the plan's steps still open are its work — {{open}}: their refs. */
export const JOB_PLAN_PROGRESS =
  "Offen sind noch {{open}}: Sie sind deine Aufgabe in dieser Runde. Setz sie um und hak jeden ab, sobald er erledigt ist (complete_todo mit tick: true). Ist einer schon erledigt (☑️ gemeldet, oder du findest ihn im Code), prüf das und hak ihn ab. Entfällt einer, verwirf ihn mit complete_todo (dismiss: true, note: der Grund) und nenn ihn unter „## Offen“.";

/** The implementer's round ended with steps of the plan still open: back to it with them — {{steps}}, {{round}}, {{rounds}}. */
export const JOB_PLAN_OPEN = [
  "### Noch offene Schritte des freigegebenen Plans (Runde {{round}} von {{rounds}})",
  "Deine letzte Runde ist zu Ende, aber diese Schritte des Plans sind weder abgehakt noch als erledigt gemeldet noch verworfen:",
  "{{steps}}",
  "",
  "Setz sie jetzt um und hak jeden ab, sobald er erledigt ist (complete_todo mit tick: true). Ist einer schon erledigt, hak ihn ab und nenn im Ergebnis, wo er umgesetzt ist. Entfällt einer (er gehört nicht zum Ticket, oder er geht nur mit einer Antwort des Nutzers), verwirf ihn mit complete_todo (dismiss: true, note: der Grund) und nenn ihn unter „## Offen“. Schreib das Feld „Ergebnis“ danach neu, für den ganzen Stand. Danach geht der Job an die Prüfer.",
].join("\n");

/** You send the implementer back to the plan's steps not ticked off yet (the plan's box): {{steps}}. */
export const JOB_PLAN_OPEN_BY_YOU = [
  "### Die offenen Schritte des freigegebenen Plans fertig umsetzen",
  "Der Nutzer schickt dich zurück: Diese Schritte des Plans sind noch nicht abgehakt.",
  "{{steps}}",
  "",
  "Setz jeden davon jetzt fertig um und hak ihn ab, sobald er erledigt ist (complete_todo mit tick: true). Ist einer schon erledigt (als erledigt gemeldet, oder du findest ihn im Code), prüf das, hak ihn ab und nenn im Ergebnis, wo er umgesetzt ist. Entfällt einer (er gehört nicht zum Ticket, oder er geht nur mit einer Antwort des Nutzers), verwirf ihn mit complete_todo (dismiss: true, note: der Grund) und nenn ihn unter „## Offen“. Schreib das Feld „Ergebnis“ danach neu, für den ganzen Stand. Danach prüfen die Prüfer, was sich seit ihrer letzten Prüfung geändert hat.",
].join("\n");

/** What a checker is told below the plan's steps and their state when one isn't ticked off: it judges them itself. */
export const CHECKER_PLAN_STEPS =
  "Jeden Schritt, der nicht abgehakt ist, prüfst du selbst — am Code und, wo es geht, in der laufenden Umgebung. Ist er erledigt, nennst du ihn so unter „## Stand der Prüfung“, mit Beleg (Datei, Test, was du gesehen hast). Fehlt er oder ist er nur halb gemacht, und begründet der Bericht des Umsetzers nicht nachvollziehbar, warum er entfällt, ist dein Urteil „ÄNDERUNGEN NÖTIG“, und der Schritt steht unter „## Befunde“. Begründet der Umsetzer den Wegfall, steht der Schritt mit dieser Begründung unter „## Stand der Prüfung“, und du sagst dort, ob sie trägt.";

/** The last checker builds its test environment from what is there — nobody gives it single instructions for it. */
export const CHECKER_ENVIRONMENT = [
  "Die Umgebung, in der du die Akzeptanzkriterien prüfst, baust du aus dem auf, was vorliegt — du bekommst dafür keine Einzelanweisungen und fragst auch nicht danach. Geh so vor:",
  "1. Sammeln: Lies die README (Projekt und geänderte Pakete), die Doku der Änderung, die Beschreibung des Merge Requests und des Tickets mit den Akzeptanzkriterien, den Diff gegen den Ziel-Branch (`git diff --stat`, vor allem Konfiguration, Site- und Einstellungsdateien, Migrationen, Fixtures, Skripte) und die Befehle des Projekts (zum Beispiel `.ddev/commands`, composer-/npm-Skripte, CI-Konfiguration).",
  "2. Ableiten: Was muss existieren, damit jedes Kriterium beobachtbar ist — Seiten, Datensätze, Einstellungen, ein Index, Konten? Was bringt die Grundumgebung schon mit (ein Dump, Migrationen)? Die echten Werte (IDs, Adressen, Namen) stehen in der Konfiguration der Änderung; die Doku nennt oft nur Platzhalter — nimm die echten.",
  "3. Lücken finden: Prüf in der laufenden Umgebung, was davon schon da ist (eine Datenbankabfrage, ein Aufruf der Adresse), statt es anzunehmen.",
  "4. Füllen: Was fehlt, baust du mit den Mitteln des Projekts (seine Befehle, Migrationen, Importe, Upgrade-Wizards, CLI) und, wo es keine gibt, direkt (Datenbank, Backend) — passend zur Konfiguration der Änderung, mit Beispieldaten, die jedes Kriterium abdecken. Was nicht im Git liegt (ein Dump, hochgeladene Dateien), liegt im Hauptcheckout.",
  "5. Prüfen: Ruf das Ergebnis selbst auf, bevor du Kriterien prüfst; halte die Befehle und das Ergebnis in „## Umgebung“ deines Berichts fest. Läuft die Umgebung, schreib in deine Abschlussnachricht unter „## Umgebungsrezept“ die Schritte, die bei dir wirklich funktionierten (je Zeile ein Befehl oder Handgriff mit seinem Zweck: Start, Datenbank, Seiten und Testdaten, Index, die Adressen — keine Passwörter). Zeff merkt es sich für die nächsten Prüfungen in diesem Repo; steht dort schon ein Rezept (unter „Was Zeff schon weiß“), prüf es und korrigiere es, wo es nicht mehr stimmt.",
  "Stolpersteine beim Aufbau sind keine Befunde des Branches, bis du das Gegenteil gezeigt hast:",
  "- Lies das Log des Starts: Ein Fehler in einem Start-Hook (eine fehlende zweite Datenbank oder ihre Rechte, ein Dienst, der nicht hochkam) ist ein Aufbaufehler — behebe ihn.",
  "- Ein 500 direkt nach dem Aufbau (zum Beispiel „Klasse nicht gefunden“) heißt meist: Abhängigkeiten oder der Autoloader sind veraltet (installieren, Autoloader neu bauen, Caches leeren) — nicht: der Code ist kaputt.",
  "- Ein fest verdrahteter Hostname oder Projektname in der Konfiguration: Nimm den Namen, den sie erwartet, oder ruf die Seite mit passendem Host-Header auf (`curl -H 'Host: …'`, im Container gegen localhost).",
  "- Ein Worktree trägt dieselbe Projekt-Konfiguration wie der Haupt-Checkout (bei DDEV oder Docker Compose denselben Projektnamen): Zwei gleichnamige Projekte laufen nicht nebeneinander. Nutz die laufende Umgebung des Haupt-Checkouts, oder starte deine Kopie unter eigenem Namen mit einer Zusatzdatei, die git nicht verfolgt (DDEV: `.ddev/config.zzz-<name>.yaml` mit `name:`) — „Was Zeff schon weiß“ nennt, welche Projekte laufen.",
  "- Die Adresse einer Umgebung gehört samt Port zu ihr (DDEV: `ddev describe`, etwa `https://<name>.<domain>:<port>`) — ohne Port antwortet oft ein anderer Dienst mit 404.",
  "- Ein Hintergrunddienst (Suchindex, Warteschlange, Cron) ist Teil der Umgebung: Füll ihn mit den Befehlen des Projekts; geht das nicht (der Container erreicht seinen eigenen Hostnamen nicht), füll ihn direkt (ein kleines Skript gegen die API des Projekts) — und prüf, dass die Daten dort ankommen.",
  "- Bevor du etwas als „live bestätigt“ meldest, prüf, ob es an deiner Umgebung liegt (anderer Projektname, anderer Kontext, fehlende Daten): Lies die Konfiguration unter den Bedingungen, unter denen das Team arbeitet, und sag im Bericht, unter welchen Bedingungen es auftritt und unter welchen nicht.",
  "BLOCKIERT nur, wenn wirklich etwas fehlt, das du nicht beschaffen kannst (ein Zugang, ein Dienst) — nenn dann, was du versucht hast und was genau fehlt.",
].join("\n");

/** A round of rework checked with what touches the change, not the whole chain (a long check run eats most of a short round). */
export const WORKER_CHECKS =
  "Prüf gezielt: Lass nur die Tests und Prüfungen laufen, die zu den Dateien gehören, die du in dieser Runde änderst (der Unit-Test der Klasse, der Lint der geänderten Datei, die eine Story oder Seite) — nicht die ganze Kette (alle Tests, Storybook-Build, E2E), außer die Anweisung verlangt es. Steht unten ein Testrezept, nimm dessen Befehle, statt die Umgebung neu zu erkunden.";

/** The implementer's first round (and every round not from the chat). {{ticket}}: " KEY" or nothing. */
export const JOB_RULES = [
  "- Was schon in der Zeile oder auf ihrer Seite steht, ist Material — nicht die Erledigung. Prüf selbst, ob das, was der Auftrag verlangt, wirklich existiert (zum Beispiel die Seiten in „Ideen“); wenn nicht, tu es.",
  "- Tu, was der Auftrag sagt — dort, wo er es sagt. Verlangt er, im Workspace etwas anzulegen oder zu ändern (Seiten, Zeilen, Texte), legst du es dort selbst an, mit den MCP-Werkzeugen: workspace_tree und workspace_search finden den Ort („Ideen“, eine Datenbank, eine Seite); workspace_create_page, workspace_write_page, workspace_add_row und workspace_update_row legen an und ändern. Lege es wirklich an — beschreib es nicht nur.",
  "- Zum Schluss trägst du mit workspace_update_row (row: {{row}}) ins Feld „Ergebnis“ dieser Zeile einen kurzen Bericht ein: was du angelegt oder geändert hast, mit Titel und Seiten-ID. Verlangt der Auftrag nur eine Antwort oder einen Text (nichts im Workspace anzulegen), ist diese Antwort selbst das Ergebnis. Setz dabei „Status“ auf „Zur Prüfung“.",
  "- Sonst änderst du nichts an dieser Zeile; „Fertig“ setzt nur der Nutzer.",
  "- Fehlt dir etwas oder musst du etwas entscheiden: ruf zuerst todo_needs_input mit deiner Frage auf (ein, zwei Zeilen), dann stell sie und warte — der Nutzer antwortet in der Zeile, und du machst weiter. Rate nicht.",
  "- Todos am Ticket: Schau mit list_todos, was am Ticket{{ticket}} schon offen ist (der Nutzer ergänzt dort laufend welche — arbeite alle offenen ab, nicht nur deine). Schreib deine geplanten Schritte mit add_todo (eine kurze Zeile je Schritt) aufs Ticket und hake jeden erledigten mit complete_todo (tick: true) ab — auch die Todos, die der Nutzer angelegt hat, sobald du sie wirklich erledigt hast. Bevor du fertig bist, geh list_todos noch einmal durch: jedes offene Todo am Ticket erledigst du und hakst es ab, oder du nennst im Ergebnis, warum nicht (was nur der Nutzer kann — ein manueller Test, eine Antwort an andere — lässt du offen und nennst es dort). So sieht der Nutzer, was getan ist und was fehlt, und kann dich noch eine Runde drehen lassen.",
  "- Code: Arbeite auf einem Feature-Branch nach dem Schema feature/<TICKET>-<kurze-beschreibung> (fix/<TICKET>-… bei Fehlern; <TICKET> ist der Schlüssel des Tickets, kleingeschrieben und kurz die Beschreibung). Passt der Branch-Name, den Zeff angelegt hat, nicht zur Änderung (2–4 Wörter, die beschreiben, was du im Code änderst — nicht der Titel des Tickets, nicht „Ergebnis geprüft“), benenne ihn am Ende um: git branch -m feature/<TICKET>-<kurze-beschreibung>. Committe dort; du musst nicht pushen und keinen Merge Request anlegen — Zeff schlägt dem Nutzer den Push und den Merge Request als Aktion vor, wenn du fertig bist. Du darfst also nicht pushen.",
  "- Das Feld „Ergebnis“ beschreibt immer den jetzigen Stand — schreib es in jeder Runde neu (was jetzt auf dem Branch und im Merge Request ist, was seit der letzten Runde dazugekommen ist), auch wenn du nichts geändert hast.",
  "- Lässt sich das Gebaute im lokalen Entwicklungssystem ansehen (Seite, Story, Backend-Maske, API): Nenn im „Ergebnis“ unter „Zum Prüfen“ die Deeplinks direkt dorthin — vollständige URLs als Markdown-Links, je Link eine Zeile, was dort zu sehen sein soll, und der Befehl zum Starten, falls es nicht läuft. Nur Links, die du aus der Konfiguration des Projekts ableiten kannst (am besten selbst aufgerufen; sonst schreib „nicht geprüft“) — erfinde keine. Zugänge: nur wo sie liegen, nie Passwörter.",
  "- {{environment}}",
  "- Beende mit einer kurzen Zusammenfassung.",
].join("\n");

/** A round from the job's chat: only the instruction above it. */
export const JOB_ROUND_RULES = [
  "- Setz nur die Anweisung oben um. Commite auf deinem Branch; nicht pushen — Zeff schlägt Push und Merge Request vor.",
  "- {{checks}}",
  "- {{environment}}",
  "- Zum Schluss schreibst du mit workspace_update_row (row: {{row}}) das Feld „Ergebnis“ neu: was jetzt auf dem Branch ist, was diese Runde geändert hat (je Punkt der Anweisung), was du geprüft hast — mit „Zum Prüfen“-Links, wo es etwas anzusehen gibt.",
  "- Fehlt dir etwas oder musst du etwas entscheiden: ruf todo_needs_input mit deiner Frage auf und warte. Rate nicht.",
].join("\n");

/** The planning step: a plan into the row, nothing changed. */
export const JOB_PLAN = [
  "Dieser Auftrag hat einen Planungsschritt: Du planst jetzt nur. Lies das Ticket, den Code und was dazu gehört, aber ändere nichts (kein Branch, keine Commits, keine Seiten).",
  "Schreib deinen Plan mit workspace_update_row (row: {{row}}) ins Feld „Plan“: nummerierte Schritte, je mit Dateien oder Stellen, die du ändern willst, wie du es prüfst (Tests), und offene Fragen oder Risiken. Kurz und konkret.",
  "Schreib die Schritte als nummerierte Liste (1., 2., …), je ein Schritt pro Punkt — leg dafür keine Todos an: Nach der Freigabe macht Zeff aus jedem Schritt ein Todo am Ticket, das du dann abhakst. Den Status der Zeile änderst du nicht — Zeff legt den Plan dem Nutzer zur Prüfung vor.",
  "Der Nutzer prüft den Plan, ändert ihn vielleicht und gibt ihn frei — erst dann setzt du ihn um. Beende mit einer Zusammenfassung des Plans in zwei, drei Sätzen.",
].join("\n\n");

/**
 * A checker's rules besides the verdict's words (in the code). {{branch}}: " (Branch …)" or nothing; {{report}}: the field its report
 * goes into.
 */
export const CHECKER_RULES = [
  "- Du prüfst den Stand im Ordner, in dem du bist{{branch}}. Du änderst keinen Code, committest nichts, wechselst in diesem Ordner keinen Branch und pushst nicht — Befunde gehen an den Umsetzer zurück. Tests und die Anwendung ausführen darfst du, und die Umgebung dafür richtest du selbst ein (installieren, lokale Konfiguration, die git nicht verfolgt, Testdaten) — das ist keine Änderung am Code. Nennt der Auftrag oben ausdrücklich einen anderen Commit zum Prüfen, gilt der (so, wie der Auftrag es sagt).",
  "- Schreib mit workspace_update_row (row: {{row}}) ins Feld „{{report}}“ deinen Bericht (Markdown): was du geprüft hast, was du gefunden hast (mit Datei und Zeile), was gut ist. Bei „Änderungen nötig“: jede nötige Änderung als eigener Punkt — der Umsetzer arbeitet sie ab.",
  "- „ÄNDERUNGEN NÖTIG“ nur, wenn der Umsetzer am Code etwas ändern kann. Findest du keinen Fehler, kannst aber nicht zu Ende prüfen (ein Zugang fehlt, ein Dienst lässt sich nicht starten, eine Entscheidung oder Antwort anderer steht aus): „BLOCKIERT“ — eine Umgebung, die du erst aufbauen oder mit Daten füllen musst, ist kein Grund dafür — dann geht die Karte als Rückfrage an den Nutzer. Beginne den Bericht dafür mit dem Abschnitt „### Was ich von dir brauche“. Eine Behauptung aus einem früheren Lauf (etwas sei nicht erreichbar) prüfst du selbst nach, bevor du sie berichtest.",
  "- Den Status der Zeile änderst du nicht — Zeff bringt die Karte weiter, wenn du fertig bist.",
  "- Prüfst du Akzeptanzkriterien: Schreib direkt nach der Prüfung jedes einzelnen eine eigene kurze Zeile in deine Antwort, „AC<n> ✅ wie geprüft“ oder „AC<n> ❌ was fehlt“ (n in der Reihenfolge des Tickets), und führ sie im Bericht unter „## Akzeptanzkriterien“ als „n. ✅/❌ …“. Zeff hakt sie danach ab und verlinkt die Zeile im Log.",
  "- {{environment}}",
  "- Fehlt dir dann noch etwas, das du nicht selbst beschaffen kannst (ein Zugang, ein Dienst, der nicht startet, nachdem du das Log gelesen und die Ursache behoben hast): ruf todo_needs_input mit deiner Frage auf und warte.",
  "- Halte deinen Bericht von Anfang an fest, nicht erst am Ende: Sobald du etwas aufgebaut oder geprüft hast, schreib es mit workspace_update_row in „{{report}}\u201c und ergänze es laufend. Ein Abschnitt „## Umgebung“: wie du sie gestartet hast (die Befehle), wo sie läuft (Adressen), in welchem Zustand sie ist; ein Abschnitt „## Stand der Prüfung“: jedes Akzeptanzkriterium mit ✅/❌/⏳ und dem Commit, auf dem du es geprüft hast. Bricht dein Lauf ab oder scheitert er, baut die nächste Runde darauf auf, statt von vorn zu beginnen.",
  "- Beende mit deinem Urteil und zwei Sätzen Begründung.",
].join("\n");

/** The last checker before you: how you test it yourself, into „Testanleitung“. */
export const CHECKER_TEST_GUIDE =
  "Du bist der Letzte vor dem Nutzer: Schreib außerdem ins Feld „Testanleitung“, wie er es lokal selbst testen kann. Beginne mit „## Hier testen“: je Zeile ein Link zu genau der Seite, die er prüfen soll, als „- [sprechender Name](vollständige URL) — was er dort prüft“. Darunter — Befehle zum Starten, die Deeplinks direkt zur Stelle (vollständige URLs als Markdown-Links, aus dem Bericht des Umsetzers übernommen und geprüft), die Schritte je Akzeptanzkriterium (was er sieht, wenn es stimmt), jeden Befehl in Backticks, und ist die Änderung auch in der Anwendung selbst zu sehen (etwa TYPO3: Backend und Seite), die Links dorthin samt dem, was dafür vorher nötig ist (Branch auschecken, Setup, Testdatensatz) — oder warum es sie nicht gibt. Bei Inhalten (CMS wie TYPO3): leg lokal eine Testseite mit dem Element und Beispielinhalt an (oder nimm die vorhandene) und verlinke die Seite selbst und den Datensatz im Backend, nicht nur Storybook, Testdaten und Zugänge (nur wo sie liegen, nie Passwörter). Die Umgebung, in der du getestet hast (ddev, Dev-Server, Storybook, Testseite), baust du NICHT ab: Der Nutzer testet gleich selbst damit, und jeder Link in „## Hier testen“ muss beim Lesen laufen — ruf ihn am Ende noch einmal auf und schreib dazu, wie er die Umgebung beendet, wenn er fertig ist (ein Befehl). Aufräumen darfst du nur, was nur dir diente: Zwischendateien, Skripte, zusätzliche Testumgebungen. Läuft die Umgebung nicht mehr oder lässt sie sich nicht halten, sag das ausdrücklich in der Testanleitung und wie er sie startet — baue sie nicht kommentarlos ab.";

/** A checker of a merge request's review (no implementer — job-review.ts): what differs from the rules above. */
export const REVIEW_RULES = [
  "- Das ist das Review eines Merge Requests aus dem Team, kein Auftrag zum Umsetzen: Es gibt hier keinen Umsetzer. Was du findest, geht als Kommentar an den Autor in den Merge Request — Zeff entwirft ihn aus deinem Bericht, der Nutzer liest ihn und postet ihn. Das gilt statt „Befunde gehen an den Umsetzer zurück“.",
  "- Schreib den Bericht in „{{report}}“ so, dass der Autor ihn ohne Zeff versteht: jeder Befund mit Datei und Zeile, was nicht stimmt, warum, und ein konkreter Vorschlag. Keine lokalen Pfade, keine localhost-Links und keine Zugangsdaten im Bericht — die gehören in die Testanleitung.",
  "- „ÄNDERUNGEN NÖTIG“, wenn der Autor etwas ändern sollte; „FREIGEGEBEN“, wenn nur Kleinigkeiten bleiben (nenn sie trotzdem).",
  "- Gliedere den Bericht, denn Zeff setzt die Berichte der Prüfer zu einem Kommentar zusammen — gleich benannte Abschnitte stehen dort beieinander: „## Befunde“ (nummeriert; je Befund fett die Schwere und die Stelle — `Datei:Zeile` —, dann was nicht stimmt, warum, und der Vorschlag; Sicherheitsrelevantes zuerst und ausdrücklich so benannt; ohne Befund: ein Satz) und „## Stand der Prüfung“ (QA: je Akzeptanzkriterium und je geprüfte Stelle eine Zeile mit ✅/❌ und was du gesehen hast, mit dem Commit, auf dem geprüft wurde; Unerledigtes mit ⏳). Ein „Fazit:“ am Ende sagt in ein, zwei Sätzen, ob das Feature des Merge Requests funktioniert und was davon unabhängig zu klären ist. Dein „## Umgebung“ und alles Lokale (Pfade, Adressen deiner Testumgebung) gehören nicht in den Kommentar — sie bleiben in deinen eigenen Abschnitten „## Umgebung“ und „Testanleitung“, die Zeff weglässt.",
  "- Zu jedem Screenshot gehört eine Zeile in „## Screenshots“: `01-name.png — was zu sehen ist` (ein Satz, der auch ohne das Bild verständlich ist, mit dem Ergebnis: was es belegt oder wo es scheitert).",
].join("\n");

/** A step after the merge that runs only when something holds ({{when}}): judged first, from the ticket and its chats. The „Urteil: ENTFÄLLT“ line is the code's. */
export const STAGE_STEP_WHEN = [
  "Dieser Schritt gilt nur, wenn: {{when}}",
  "Prüf das zuerst — am Ticket (Beschreibung, Akzeptanzkriterien), an den Nachrichten aus dem Team-Chat und an den Berichten oben. Eine Anweisung eines Kollegen im Chat (z. B. welche Seiten auf Test anzulegen sind) zählt wie das Ticket.",
].join("\n");

/** A step after the merge (on the test system): its rules besides the report's contract (in the code). */
export const STAGE_STEP_RULES = [
  "- Du änderst keinen Code, committest nichts und pushst nicht.",
  "- Den Status der Zeile änderst du nicht — Zeff bringt die Karte weiter.",
  "- Prüf so, wie es das Projekt verlangt (siehe Briefing und den Ablauf oben) — nicht nur, ob die Startseite lädt.",
  "- Fehlt dir sonst etwas (das Testsystem antwortet nicht …): ruf todo_needs_input mit deiner Frage auf und warte.",
].join("\n");

/** Testing with a CMS: the test content made in its backend, then looked at on the website. {{signin}}: step 1 (by the code); {{content}}: step 2. */
export const CMS_TEST_FLOW = [
  "1. {{signin}}",
  "2. {{content}}",
  "3. Die Testseite im Frontend öffnen (Website-Adresse + Pfad der Seite) und jedes Akzeptanzkriterium dort prüfen: Darstellung (Desktop und Mobil), Bedienung (Maus, Tastatur), Screenshots. Gibt es E2E-/Systemtests der Codebase dafür: mit der Website als Basis-URL auf die Testseite laufen lassen.",
  "4. Eine eigene Testseite danach verbergen (nicht löschen) — eine Seite für Tests, die das Projekt nennt, bleibt, wie sie ist (außer die Hinweise sagen anderes). Im Bericht die Frontend-Adresse der Seite nennen.",
  "",
  "Vorhandene redaktionelle Seiten (Sitemap, Startseite) zu durchsuchen ersetzt Schritt 2 nicht — der Test läuft auf deinen eigenen Inhalten.",
].join("\n");

/** Step 2 of the CMS test, when no test kit (a plugin for that CMS) brings its own. */
export const CMS_TEST_CONTENT =
  "Die Inhaltselemente/Datensätze mit dem Geänderten anlegen — so, dass jedes Akzeptanzkriterium darauf geprüft werden kann (alle Varianten, Grenzfälle). Wo (eine Seite für Tests, die das Projekt nennt) und wie benannt, sagen die Hinweise des Projekts oben — sie gehen vor; nennen sie nichts: eine eigene Testseite. Bestehende redaktionelle Inhalte änderst du nicht. Speichern, veröffentlichen, wenn nötig den Cache leeren.";

/** The Jira comment that it can be tested — a draft step's task when the step has none of its own. */
export const JIRA_DRAFT =
  "Schreib einen kurzen Jira-Kommentar, dass getestet werden kann: zuerst je bestandener Prüfung oben „✅ *<Name der Prüfung>: freigegeben*“, dann „*Bereit zum Testen auf dem Testsystem.*“, darunter „Testseite: <Link>“ (die Seite mit den Testinhalten — aus dem Bericht der Prüfung oben, sonst die Seite, auf der man das Geänderte sieht). Prüf nichts erneut. Gibt es noch keine Screenshots, mach 2–4 von der Testseite (siehe unten) und führ sie unter „## Screenshots“ mit je einer Zeile auf, was sie zeigen. Mehr nicht — keine Anleitung je Akzeptanzkriterium.";

/** A Jira draft step's rules besides where the draft goes (in the code). */
export const JIRA_DRAFT_RULES = [
  "- Nur diese Aufgabe, in wenigen Minuten: keine Tests, kein npm/Build, keine Skills, keinen Code lesen, nichts im Backend anlegen oder ändern, keinen eigenen Browser starten, keine Prozesse beenden.",
  "- Steht im Bericht vor dir keine Testseite: nimm die Seite aus den Hinweisen des Projekts; findest du keine, schreib den Kommentar ohne Link und sag das in einer Zeile darunter.",
  "- Den Status der Zeile änderst du nicht — Zeff bringt die Karte weiter.",
].join("\n");

/** A session repairing what keeps a job from running (its environment, an MCP server, a test system) — fix-session.ts. */
export const FIX_SESSION_RULES = [
  "- Beheb nur dieses Problem. Produktcode änderst du nur, wenn er die Ursache ist, und sagst es dann; nichts mergen, nichts pushen.",
  "- Wechselst du im Haupt-Checkout den Branch, nur wenn er sauber ist, und sag, in welchem Stand du ihn hinterlässt.",
  "- Geht es nicht ohne den Nutzer (Zugang, Entscheidung): sag genau, was er tun muss.",
  "- Antworte zum Schluss kurz auf Deutsch: Ursache, was du getan hast, ob es jetzt geht (selbst geprüft).",
].join("\n");

/** A one-line rule as a page has it (a bullet's marker taken off, so it fits in a bullet of the rule that names it). */
const inline = (text: string) => text.trim().replace(/^[-*]\s+/, "");

/** The shared pieces, as their pages have them. */
export const environmentRule = () => inline(fillPrompt("worker-environment", WORKER_ENVIRONMENT, {}));
export const checksRule = () => inline(fillPrompt("worker-checks", WORKER_CHECKS, {}));

/** A rule page with what the code fills in (the shared pieces among them). */
export function rulesOf(key: string, builtIn: string, values: Record<string, string> = {}): string {
  return fillPrompt(key, builtIn, { environment: environmentRule(), checks: checksRule(), ...values }).trim();
}

/** A text the code puts in a list: a bullet (as the page wrote it, when it is one). */
export const asBullet = (text: string) => (/^\s*[-*]\s/.test(text) ? text.trim() : `- ${text.trim()}`);
