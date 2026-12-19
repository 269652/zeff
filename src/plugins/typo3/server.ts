import path from "node:path";
import { toolNamesLine } from "@/lib/ext/work";
import { signInFormsPoint } from "@/lib/sign-in-forms";
import { testKitsPoint, type TestKitContext } from "@/plugins/workspace/test-kits";

/**
 * What the TYPO3 plugin brings (server only):
 *  - TYPO3's sign-in (lib/sign-in-forms.ts): its login page's fields — "Test login" and the QA browser fill them without guessing.
 *  - A test kit (workspace/test-kits.ts): an agent testing on a TYPO3 test system makes its test page and content with typo3-data.cjs —
 *    TYPO3's own record saving (the DataHandler) called in the signed-in QA browser — instead of clicking through the backend's forms.
 * Only for a backend that is TYPO3: the environment says so ("TYPO3 …"), or its address is TYPO3's ("…/typo3/…").
 */

signInFormsPoint.contribute("typo3", [
  {
    // (seen on a TYPO3 13 backend …/typo3/login: form#typo3-login-form posting to /typo3/login?loginProvider=…; signed in: …/typo3/main)
    id: "typo3",
    label: "TYPO3",
    names: /typo\s*3/i,
    detect: "#typo3-login-form, #t3-username",
    user: "#t3-username",
    password: "#t3-password",
    submit: "#t3-login-submit",
    error: "#t3-login-error",
    // (TYPO3 sends the password as "userident" — its login script copies #t3-password there on submit)
    passwordAlso: "#t3-field-userident",
    notes: "hidden in its form: login_status, loginRefresh, __RequestToken; userident gets the password (TYPO3's script copies it on submit — set it yourself too); hidden callouts (cookies, referrer) on every login page",
  },
]);

/** Whether the backend is TYPO3. */
export function isTypo3(c: Pick<TestKitContext, "cms">): boolean {
  if (c.cms.kind && /typo\s*3/i.test(c.cms.kind)) return true;
  try {
    return /\/typo3(\/|$)/i.test(new URL(c.cms.url).pathname);
  } catch {
    return false;
  }
}

/** The helper an agent runs (in this plugin's folder of the Zeff checkout). */
export const typo3DataScript = () => path.join(process.cwd(), "src", "plugins", "typo3", "typo3-data.cjs");

testKitsPoint.contribute("typo3", [
  {
    id: "data",
    applies: isTypo3,
    lines: () => {
      const run = `node "${typo3DataScript()}"`;
      return [
        "### TYPO3-Testdaten — ohne Klicken durchs Backend",
        "Testseiten und Inhaltselemente legst du NICHT über die Formulare des Backends an (Seitenbaum, Kontextmenü, Formular-Rahmen), sondern mit diesem Hilfsprogramm. Es speichert über TYPO3s eigenes Speichern (den DataHandler) im angemeldeten QA-Browser — mit den Rechten des angemeldeten Redakteurs:",
        "```",
        `${run} pages "Abnahme"          # Seiten mit „Abnahme“ im Titel: uid und Titel`,
        `${run} children <uid>           # Unterseiten einer Seite: uid, Seite oder Ordner, Titel`,
        `${run} content <seiten-uid>     # Inhaltselemente einer Seite (uid, Überschrift, verborgen) und ihre Adresse auf der Website`,
        `${run} record <tabelle> <uid>   # die echten Feldnamen und Werte eines Datensatzes und seine Kinder`,
        `${run} write daten.json         # Datensätze anlegen/ändern — {"data": {...}, "cmd": {...}} wie im DataHandler`,
        `${run} hide-page <uid>          # Seite verbergen (nicht löschen)`,
        `${run} delete <tabelle> <uid>   # einen eigenen Datensatz löschen`,
        `${run} clear-cache <seiten-uid> # Cache der Seite leeren`,
        "```",
        "Beispiel daten.json — eine Testseite unter einer vorhandenen (pid = deren uid) und ein Inhaltselement darauf; neue Datensätze heißen NEW…, und ein NEW-Schlüssel kann als pid eines anderen stehen:",
        "```json",
        '{ "data": {',
        '  "pages":      { "NEW1": { "pid": 743, "title": "Tab-Akkordeon", "hidden": 0 } },',
        '  "tt_content": { "NEW2": { "pid": "NEW1", "CType": "<CType aus der Codebase>", "header": "Fall 1: …", "colPos": 0 } }',
        "} }",
        "```",
        "Feldnamen NIE raten — nachsehen: `record <tabelle> <uid>` zeigt die echten Felder eines Datensatzes mit ihren Werten und seine Kinder (Inline/Collections: Feld → Kind-Tabelle → uids); `record tt_content new <seiten-uid> <CType>` die Felder eines neuen Elements dieses Typs, `record <kind-tabelle> new <seiten-uid>` die eines neuen Kinds. Content Blocks: der Elternsatz bekommt seine neuen Kinder im Feld, das `record` nennt (z. B. shopcore_tabaccordion_tabs, nicht „tabs“), als kommagetrennte NEW-Liste; verschachtelte Kinder (Einträge eines Tabs) ebenso im Feld des Kinds; jedes Kind mit „sorting“ (10, 20, 30 …) für die Reihenfolge. foreign_table_parent_uid setzt TYPO3 selbst.",
        "Danach mit `record` prüfen, ob alles hängt, wo es soll — und Doppeltes mit `delete <tabelle> <uid>` entfernen.",
        "`write` sagt die uid der neuen Seite (NEW1 → page …). Welche Felder ein Inhaltselement hat (CType, eigene Spalten, Inline-Kinder wie Tabs/Akkordeon-Einträge als eigene Datensätze mit Verweis auf das Elternelement), liest du in der Codebase nach: TCA (Configuration/TCA, Overrides), TypoScript/TSconfig, die Templates. Inline-Kinder legst du als eigene Datensätze mit NEW-Schlüssel an und trägst sie im Feld des Elternelements als kommagetrennte Liste ihrer Schlüssel ein (z. B. \"tx_…_items\": \"NEW3,NEW4\").",
        "Antwortet es „TYPO3 refused: …“ oder „TYPO3 answered 500 …“, steht dort, was TYPO3 sagt (Feld, Rechte, die Ausnahme) und welche Daten ankamen — schau mit `content` nach, was schon gespeichert ist, korrigier die Daten (Feldnamen und Kind-Tabellen aus dem TCA/den Content-Block-Configs, nicht geraten) und schick sie erneut, statt auf die Formulare auszuweichen. Exit-Code 3 heißt nicht angemeldet: „Zugang falsch: backend <Adresse>“ (siehe unten). Nur wenn eine Route fehlt (das Programm sagt es), nimmst du die Formulare im QA-Browser.",
        "Die daten.json schreibst du als Datei (UTF-8) mit deinem Datei-Werkzeug — nicht als Text durch eine PowerShell-Pipe (`$x | node`): dabei werden Umlaute zu „?“. Das Hilfsprogramm lehnt solchen Text ab.",
        "Nachsehen geht ebenfalls damit: welche Seiten es gibt (`pages`, `children`), was auf einer Seite steht und unter welcher Adresse sie auf der Website liegt (`content` — nimm diese Adresse, rate keine Pfade). Ein Ordner (doktype 254) erscheint nicht auf der Website: Inhalte gehören auf eine Seite darunter. Ein Element ändern: `write` mit seiner uid statt NEW… ({\"data\": {\"tt_content\": {\"3419\": {\"header\": \"…\"}}}}).",
        "Das Backend im Browser brauchst du dafür nicht — höchstens zum Anschauen, wenn das Hilfsprogramm etwas nicht kann.",
      ];
    },
    // A plugin's MCP server does the same through tools — then the agent is told those: one way, not three (tools, this helper, its own
    // Playwright code). The browser's (the Browser MCP plugin: `workerMcpServers.browser`) first: the backend as an editor uses it — pages,
    // plugins and their settings, and what no record tool reaches (site settings, scheduler tasks, the index queue); the TYPO3 MCP's
    // (`workerMcpServers.typo3`) then only to look things up. Without the browser's: the TYPO3 MCP writes the records.
    mcp: [
      {
        server: "browser",
        lines: (_c, key, servers) => {
          const t3 = servers.find((s) => s.endsWith("-typo3"));
          return [
            `### TYPO3 auf dem Testsystem — im Backend, mit dem QA-Browser (${key})`,
            `Was auf dem Testsystem einzurichten ist — Ordner und Seiten, Inhaltselemente und Plugins mit ihren Einstellungen (Reiter für Reiter), Seiteneigenschaften, Datensätze, die Site Settings (Site Management → Settings), Scheduler-Aufgaben (System → Scheduler), die Index Queue einer Suche —, richtest du im TYPO3-Backend ein, wie eine Redakteurin: mit den browser_*-Werkzeugen von ${key} im angemeldeten QA-Browser. Kein eigener Playwright- oder Browser-Code.`,
            ...(t3
              ? [
                  `Zum Nachsehen nimmst du die Lesewerkzeuge des TYPO3-MCP (${t3}) — schneller als durchs Backend zu klicken, und mit wenigen Aufrufen:`,
                  "- `typo3_page_info` (uids) — viele Seiten auf einmal: gibt es sie, was sind sie, wo hängen sie. Damit prüfst du die IDs aus Konfiguration und Anleitung in EINEM Aufruf.",
                  "- `typo3_tree` (uid, Tiefe) — den Seitenbaum unter einer Seite auf einmal, statt Ebene für Ebene",
                  "- `typo3_find_pages` (texts: mehrere Titel auf einmal), `typo3_content` (was auf einer Seite liegt und ihre Adresse), `typo3_record` (die echten Felder und Plugin-Einstellungen eines Datensatzes — mit fields nur die, die du brauchst; mit new_on_page und ctype die Felder, die ein neues Element hätte — nur Lesen, es legt nichts an)",
                  "Was das TYPO3-MCP direkt speichern kann, machst du damit und nicht mit Klicken: Seiten sichtbar oder verborgen (`typo3_set_pages_hidden`, mehrere auf einmal), Felder von Seiten und Inhalten, neue Seiten und Elemente (`typo3_write`, wie TYPO3s DataHandler sie nimmt), `typo3_clear_cache`. Im Backend klickst du nur, was diese Werkzeuge nicht können (die Einstellungen eines Plugins im Formular, Site Settings, Scheduler, Index Queue). Danach prüfst du mit `typo3_record`.",
                  toolNamesLine(t3, ["typo3_status", "typo3_page_info", "typo3_tree", "typo3_find_pages", "typo3_children", "typo3_content", "typo3_record", "typo3_write", "typo3_set_pages_hidden", "typo3_hide_page", "typo3_clear_cache"]),
                ]
              : []),
            "",
            "Jeder Lauf ist wiederholbar, ohne etwas doppelt anzulegen (idempotent):",
            "1. Erst nachsehen, dann anlegen: vor jedem Ordner, jeder Seite, jedem Element, jeder Scheduler-Aufgabe prüfst du, ob es das schon gibt — im Seitenbaum bzw. der Liste, unter den IDs, die die Site Settings und die Anleitung nennen, im Bericht des letzten Laufs, am Ticket-Schlüssel im Titel.",
            "2. Gibt es es schon: öffnen und auf den Zielwert bringen — kein zweites anlegen. Gibt es es doppelt (von einem früheren Lauf): das Doppelte verbergen und im Bericht nennen; redaktionelle Inhalte anderer änderst du nicht.",
            "3. Neues bekommt einen festen Namen (wie in der Anleitung, sonst mit dem Ticket-Schlüssel), damit der nächste Lauf es wiederfindet.",
            "4. Einstellungen setzt du auf den Zielwert, statt etwas anzuhängen; was schon stimmt, lässt du. Nach dem Speichern lädst du neu und siehst nach, dass der Wert übernommen ist (TYPO3 verwirft manches still).",
            "5. Im Bericht je Punkt: angelegt (uid) / angepasst (uid: was) / war schon richtig (uid).",
            "Danach den Cache leeren (Backend: Cache-Menü oben) und die Seiten auf der Website ansehen.",
          ];
        },
        makeContent: () =>
          "2. Die Inhaltselemente/Datensätze mit dem Geänderten im Backend über den QA-Browser einrichten — so, dass jedes Akzeptanzkriterium darauf geprüft werden kann (alle Varianten, Grenzfälle). Auf welcher Seite und wie benannt, sagen die Hinweise des Projekts oben — sie gehen vor; nennen sie nichts: eine eigene Testseite. Erst nachsehen, was es schon gibt, dann angleichen statt neu anlegen (idempotent, siehe oben). Bestehende redaktionelle Inhalte änderst du nicht. Danach den Cache leeren.",
      },
      {
        server: "typo3",
      lines: (_c, key) => [
        `### TYPO3-Testdaten — mit den Werkzeugen des TYPO3-MCP (${key})`,
        "Seiten, Inhaltselemente und Datensätze auf dem Testsystem liest und schreibst du NUR mit diesen Werkzeugen — nicht über die Formulare des Backends und nicht mit eigenem Playwright-Code. Sie speichern über TYPO3s eigenes Speichern (den DataHandler) im angemeldeten QA-Browser, mit den Rechten des angemeldeten Redakteurs:",
        "- `typo3_status` — zuerst: ob das Backend erreichbar und der Browser angemeldet ist",
        "- `typo3_page_info` (uids) — viele Seiten auf einmal: gibt es sie, was sind sie, wo hängen sie; `typo3_tree` (uid, Tiefe) — der Seitenbaum auf einmal; `typo3_find_pages` (texts: mehrere Titel auf einmal), `typo3_children` (uid; 0 = oberste Ebene) — welche Seiten es gibt",
        "- `typo3_content` (Seiten-uid) — was auf einer Seite liegt und unter welcher Adresse sie auf der Website steht (diese Adresse nehmen, keine Pfade raten)",
        "- `typo3_record` (Tabelle, uid — oder new_on_page und ctype für ein neues Element) — die echten Feldnamen, Werte, Inline-Kinder und die Einstellungen eines Plugins (FlexForm) samt den Werten, die ein Auswahlfeld anbietet. Feldnamen und Werte NIE raten, hier nachsehen — auch nicht im Frontend",
        "- `typo3_write` ({data, cmd} wie TYPO3s DataHandler: neue Datensätze heißen NEW…, ein NEW-Schlüssel kann als pid eines anderen stehen) — anlegen und ändern; es liest danach zurück und nennt, was TYPO3 nicht übernommen hat",
        "- `typo3_hide_page`, `typo3_delete` (nur eigene Datensätze), `typo3_clear_cache` (nach dem Anlegen, bevor du die Seite ansiehst)",
        "Welche Felder ein Inhaltselement hat und welche Werte es braucht, liest du in der Codebase nach (TCA, Content-Block-Configs, FlexForms, Templates) und mit `typo3_record`. Meldet ein Werkzeug „TYPO3 refused …“ oder einen 500: Daten korrigieren und erneut schreiben, statt auf die Formulare auszuweichen. Nicht angemeldet: „Zugang falsch: backend <Adresse>“ (siehe unten).",
        toolNamesLine(key, ["typo3_status", "typo3_page_info", "typo3_tree", "typo3_find_pages", "typo3_children", "typo3_content", "typo3_record", "typo3_write", "typo3_hide_page", "typo3_delete", "typo3_clear_cache"]),
        "Den QA-Browser nimmst du danach nur zum Ansehen und für Screenshots der fertigen Seiten.",
        `Nur wenn der Server nicht antwortet: dasselbe mit dem Hilfsprogramm \`node "${typo3DataScript()}" <befehl>\` (pages, children, content, record, write <datei.json>, hide-page, delete, clear-cache) — schreib das in den Bericht.`,
      ],
      makeContent: () =>
        "2. Die Inhaltselemente/Datensätze mit dem Geänderten anlegen — so, dass jedes Akzeptanzkriterium darauf geprüft werden kann (alle Varianten, Grenzfälle). Auf welcher Seite (mit `typo3_find_pages` suchen) und wie benannt, sagen die Hinweise des Projekts oben — sie gehen vor; nennen sie nichts: eine eigene Testseite. Mit `typo3_write` des TYPO3-MCP (oben) — nicht über die Formulare, nicht mit eigenem Browser-Code. Bestehende redaktionelle Inhalte änderst du nicht. Danach `typo3_clear_cache` der Seite.",
      },
    ],
    makeContent: () =>
      "2. Die Inhaltselemente/Datensätze mit dem Geänderten anlegen — so, dass jedes Akzeptanzkriterium darauf geprüft werden kann (alle Varianten, Grenzfälle). Auf welcher Seite (mit `pages` suchen) und wie benannt, sagen die Hinweise des Projekts oben — sie gehen vor; nennen sie nichts: eine eigene Testseite. Alles in EINER daten.json und mit EINEM `write` des TYPO3-Hilfsprogramms (oben) — nicht über die Formulare. Bestehende redaktionelle Inhalte änderst du nicht. Danach `clear-cache <uid>` der Seite.",
  },
]);
