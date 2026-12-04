/**
 * The debts overview as the plugin's app view (contributes.appViews → views/debts.html): the built-in's own template (view-template.meta.ts) taken as it is and
 * converted — its data comes from the lambda `finances.debts-app` (`<data>`, data.app.*), its eight custom parts are made of the kit's own elements:
 * the figure changed in place for your own debts (a dialog), paying with a GiroCode (a dialog), removing an own debt (a confirmed button), the form for a new
 * debt (a dialog and a flow), your income (a dialog saving the preference), and the two charts (the kit's chart over rows the lambda gives).
 * Left out so far: who is on a debt's other side (changing it), and the promises to write down as debts. Called by scripts/port-finances.mts.
 *
 * Only in the port: the switch "Without private loans", and the tab "What I can pay" — a sheet to send a creditor (printed): the attachable
 * amount, the instalments already paid to others, the offer, and how it grows as those end.
 */
import { translator } from "../../src/lib/i18n/shared";
import { DEBTS_VIEW } from "../../src/plugins/finances/view-template.meta";

const MONEY: Record<string, { text: string; label: string }> = {
  total: { text: "{{ total | euro }}", label: "Total" },
  open: { text: "{{ open | euro }}", label: "Open" },
  installment: { text: "{{ installment | euro | default('—') }}", label: "Instalment" },
  due: { text: "{{ dueText | default('—') }}", label: "Next due" },
};

/** Said where private loans are left out — on screen how many, on paper only that they are. */
const HIDDEN = `{{#if data.app.hidden}}
<noprint><small><muted>Private loans left out: {{ data.app.hidden.count }} ({{ data.app.hidden.open | euro }}).</muted></small></noprint>
<printonly><small><muted>Private loans are not listed here.</muted></small></printonly>
{{/if}}`;

/** The tab "What I can pay" (data.app.pay). */
const PAY = `<noprint>
<box>
  <col gap=2>
    <grid cols=2 gap=2 min=240>
      <select bind="payto" label="For which creditor" options="{{ data.app.pay.targets | tojson }}"/>
      <input bind="attachable" type=number label="Attachable a month (as the creditor or the court named it)"/>
      <input bind="offer" type=number label="Your offer a month (empty: what is free)"/>
      <input bind="basis" label="Where the attachable amount is from"/>
    </grid>
    <toggle bind="stepup" label="Instalments that end go to this creditor too"/>
  </col>
</box>
</noprint>

{{#if not data.app.pay.ready}}
  <noprint><muted>Choose the creditor and enter the attachable amount.</muted></noprint>
{{#else}}

<text>To: {{ data.app.pay.to.who }} {{ data.app.pay.to.ref }}</text>
<grid cols=4 min=170>
  {{#if data.app.income}}<tile label="Net income a month" value="{{ data.app.income | euro }}"/>{{/if}}
  <tile label="Attachable a month" value="{{ data.app.pay.attachable | euro }}" sub="{{ data.app.pay.basis }}"/>
  <tile label="Instalments to others a month" value="{{ data.app.pay.deducted | euro }}"/>
  <tile label="My offer a month" value="{{ data.app.pay.offer | euro }}"/>
</grid>
<noprint>
  {{#if data.app.pay.unsure}}<box tone=warn><text>No due day is set for: {{ data.app.pay.unsure }}. Check that these are really agreed or paid before you send this sheet.</text></box>{{/if}}
  {{#if data.app.pay.over}}<box tone=warn><text>That is {{ data.app.pay.over | euro }} more than is free.</text></box>{{/if}}
  {{#if data.app.pay.under}}<box tone=warn><text>{{ data.app.pay.under | euro }} a month would stay free — the creditor will see that.</text></box>{{/if}}
</noprint>

<section title="Instalments to other creditors">
  <datatable source="data.app.pay.rows" empty="None running.">
    <column label="Creditor">{{ who }} <small><muted>{{ ref }}</muted></small></column>
    <column label="A month" align=right foot="{{ data.app.pay.deducted | euro }}">{{ rate | euro }}</column>
    <column label="Until" nowrap=true>{{ until }}</column>
  </datatable>
</section>
<text>Attachable {{ data.app.pay.attachable | euro }}, less {{ data.app.pay.deducted | euro }}: {{ data.app.pay.free | euro }} a month are free.</text>

{{#if data.app.pay.hasLater}}
<section title="Instalments agreed for later">
  <datatable source="data.app.pay.later">
    <column label="Creditor">{{ who }} <small><muted>{{ ref }}</muted></small></column>
    <column label="A month" align=right>{{ rate | euro }}</column>
    <column label="From month" nowrap=true>{{ from }}</column>
  </datatable>
</section>
{{/if}}

{{#if data.app.pay.hasWaiting}}
<section title="Also open, with no instalment yet">
  <datatable source="data.app.pay.waiting">
    <column label="Creditor">{{ who }} <small><muted>{{ ref }}</muted></small></column>
    <column label="Open" align=right>{{ open | euro }}</column>
  </datatable>
</section>
{{/if}}

{{#if data.app.pay.grows}}
<section title="What this creditor gets">
  <datatable source="data.app.pay.steps">
    <column label="From month" nowrap=true>{{ from }}</column>
    <column label="A month" align=right>{{ amount | euro }}</column>
    <column label="Because">{{#if ended}}<text>paid off: {{ ended }}</text>{{/if}}{{#if begins}}<text>starts: {{ begins }}</text>{{/if}}</column>
  </datatable>
</section>
{{/if}}

{{#if data.app.pay.paidBy}}<text>Paid this way, the {{ data.app.pay.to.open | euro }} open are settled by {{ data.app.pay.paidBy }} (without interest).</text>{{/if}}
{{/if}}
`;

export function debtsViewTemplate(): string {
  const t = translator("en");
  let s = DEBTS_VIEW.defaultTemplate(t);

  // 1) the data: the lambda's, not the page's app.* — loading and error as the kit's <data> says them
  s = s.replace(/\{\{#if app\.loading\}\}/g, "{{#if not data.app}}").replace(/\{\{#if app\.error\}\}/g, "{{#if data.app_error}}").replace(/\{\{ app\.error \}\}/g, "{{ data.app_error }}");
  s = s.replace(/(^|[^\w.])app\./g, "$1data.app.");
  s = s.replace(
    '<state name="fixed" value="true"/>',
    `<state name="fixed" value="true"/>
<state name="edit" value=""/>
<state name="paying" value=""/>
<state name="addopen" value=""/>
<state name="sideedit" value=""/>
<state name="incomeedit" value=""/>
<state name="noprivate" value="false" keep="true"/>
<state name="payto" value="" keep="true"/>
<state name="attachable" value="" keep="true"/>
<state name="offer" value="" keep="true"/>
<state name="basis" value="" keep="true"/>
<state name="stepup" value="true" keep="true"/>
<data name="app" lambda="finances.debts-app" with="dir={{ state.dir }}, withFixed={{ state.fixed }}, noPrivate={{ state.noprivate }}, to={{ state.payto }}, attachable={{ state.attachable }}, offer={{ state.offer }}, basis={{ state.basis }}, stepup={{ state.stepup }}" debounce=500 hold="withFixed, noPrivate, to, attachable, offer, basis, stepup"/>
<on event="debt-changed" action="reload"/>`,
  );

  // 2) the parts
  s = s.replace(/<part name="debts\.money" field="(\w+)" debt="\{\{ id \}\}"\/>/g, (_m, f: string) => {
    const m = MONEY[f];
    // (print=true: a link that is a name or a figure is part of the printed list — without it the print has holes)
    return `{{#if manual}}<button action="state" state="edit" value="{{ id }}" label="${m.text}" variant=link print=true/>{{#else}}${m.text}{{/if}}`;
  });
  s = s.replace(/<part name="debts\.side" debt="\{\{ id \}\}"\/>/g, '{{#if creditorId}}<button action="state" state="sideedit" value="{{ id }}" label="✎" variant=quiet/>{{/if}}');
  s = s.replace(/<part name="debts\.pay" debt="\{\{ id \}\}"\/>/g, '<button action="state" state="paying" value="{{ id }}" label="Pay" variant=plain/>');
  s = s.replace(/<part name="debts\.delete" debt="\{\{ id \}\}"\/>/g, '<button do="db.archive" with="row={{ id }}" confirm="Remove this debt?" emit="debt-changed" label="✕" variant=quiet/>');
  s = s.replace(
    '<part name="debts.income"/>',
    // (a prompt to enter it is a button for the screen only)
    `{{#if data.app.income}}<button action="state" state="incomeedit" value="1" label="{{ data.app.income | euro(0) }}" variant=link print=true/>{{#else}}<button action="state" state="incomeedit" value="1" label="Set your income" variant=link/>{{/if}}`,
  );
  s = s.replace('<part name="debts.add"/>', `<row gap=2 justify=end><button action="state" state="addopen" value="1" label="+ Debt" variant=primary/></row>`);
  s = s.replace('<part name="debts.balance-chart"/>', `<chart kind=line source="data.app.balance" group="label" value="value"/>`);
  s = s.replace('<part name="debts.monthly-chart"/>', `<chart kind=column source="data.app.monthlyRows" group="month" value="amount" series="name"/>`);
  // 2b) the port's own: the tab "What I can pay", the switch for private loans (and what it says)
  const put = (from: string, to: string) => {
    if (!s.includes(from)) throw new Error("debts view: the built-in's template changed, not found: " + from.slice(0, 60));
    s = s.replace(from, () => to);
  };
  put('options="owe:Creditors overview, owed:Debtors overview"', 'options="owe:Creditors overview, owed:Debtors overview, pay:What I can pay"');
  const heading = /<heading level=2>\{\{ data\.app\.owe \?[^\n]*<\/heading>/.exec(s)?.[0];
  if (!heading) throw new Error("debts view: the printed heading changed");
  // (the printed heading as words of its own per side — a sentence a condition picks inside {{ }} in running text isn't translated)
  put(heading, `{{#if data.app.pay}}<heading level=2>What I can pay each month</heading>{{#else}}{{#if data.app.owe}}<heading level=2>Creditors overview</heading>{{#else}}<heading level=2>Debtors overview</heading>{{/if}}{{/if}}`);
  put('<button action="open" row="{{ id }}" label="{{ creditor }}" variant=link/>', '<button action="open" row="{{ id }}" label="{{ creditor }}" variant=link print=true/>');
  put('<button action="print" label="Print / save as PDF"/>\n</row>', '<toggle bind="noprivate" label="Without private loans"/>\n  <button action="print" label="Print / save as PDF"/>\n</row>\n' + HIDDEN);
  put("{{#else}}\n\n<grid cols=4 min=190>", `{{#else}}\n{{#if data.app.pay}}\n${PAY}{{#else}}\n\n<grid cols=4 min=190>`);

  if (/<part /.test(s)) throw new Error("debts view: a part of the built-in's template has no replacement: " + (/<part [^>]*>/.exec(s)?.[0] ?? ""));

  // 3) the dialogs, once, before the end of the page
  const owner = "{{#if not data.app}}";
  void owner;
  const dialogs = `
<dialog bind="edit" title="Change this debt">
  {{#each data.app.debts | where('id', state.edit)}}
  <col gap=2>
    <heading level=3>{{ creditor }}</heading>
    <grid cols=2 gap=2 min=150>
      <input bind="e_total" type=number label="Total" value="{{ total }}"/>
      <input bind="e_open" type=number label="Open" value="{{ open }}"/>
      <input bind="e_installment" type=number label="Instalment" value="{{ installment }}"/>
      <input bind="e_due" type=date label="Next due" value="{{ due }}"/>
      <input bind="e_day" type=number label="Plan's day of the month" value="{{ day }}"/>
    </grid>
    <row gap=2>
      <button do="db.set-cells" with="row={{ id }}, cells.debttotal={{ state.e_total }}, cells.debtopen={{ state.e_open }}, cells.debtrate={{ state.e_installment }}, cells.debtdue={{ state.e_due }}, cells.debtday={{ state.e_day }}" done="Saved." then="edit=" emit="debt-changed" label="Save" variant=primary/>
    </row>
  </col>
  {{/each}}
</dialog>

<dialog bind="paying" title="Pay">
  {{#each data.app.debts | where('id', state.paying)}}{{#if payment}}
  <col gap=2>
    <heading level=3>{{ payment.name }}</heading>
    <girocode name="{{ payment.name }}" iban="{{ payment.iban }}" bic="{{ payment.bic }}" amount="{{ payment.amount }}" purpose="{{ payment.purpose }}"/>
    <small><muted>{{ payment.iban }} · {{ payment.amount | euro }} · {{ payment.purpose }}</muted></small>
  </col>
  {{/if}}{{/each}}
</dialog>

<dialog bind="incomeedit" title="Your income a month">
  <col gap=2>
    <input bind="incomeval" type=number label="Net income a month" value="{{ data.app.income }}"/>
    <row gap=2>
      <button do="pref.set" with="plugin=finances-ext, key=cases.income, value={{ state.incomeval }}" then="incomeedit=" emit="debt-changed" label="Save" variant=primary/>
      <button do="pref.set" with="plugin=finances-ext, key=cases.income, value=null" then="incomeedit=" emit="debt-changed" label="Use what the statements say"/>
    </row>
  </col>
</dialog>

<dialog bind="sideedit" title="Who is on the other side?">
  {{#each data.app.debts | where('id', state.sideedit)}}
  <col gap=2>
    <input bind="s_who" label="A contact's name — a new one is made" value="{{ creditor }}"/>
    <row gap=2>
      <button run="finances.set-side" with="row={{ id }}, who={{ state.s_who }}" done="Saved." then="sideedit=" emit="debt-changed" label="Save" variant=primary/>
    </row>
  </col>
  {{/each}}
</dialog>

<dialog bind="addopen" title="New debt or claim">
  <col gap=2>
    {{#if data.app.suggestions}}
    <box>
      <small><muted>Your promises with an amount — write them down as debts?</muted></small>
      {{#each data.app.suggestions}}
      <row gap=2 justify=between>
        <col><b>{{ name }} · {{ amount | euro }}{{#if dueText}} · {{ dueText }}{{/if}}</b><small><muted>{{ text }}</muted></small></col>
        <button run="finances.debt-from-claim" with="who={{ name }}, dir={{ dir }}, amount={{ amount }}, due={{ due }}, claim={{ claimId }}" done="Added." emit="debt-changed" label="+ As a debt"/>
      </row>
      {{/each}}
    </box>
    {{/if}}
    <row gap=2><button action="state" state="n_dir" value="owe" label="I owe" variant="{{ state.n_dir == 'owed' ? 'plain' : 'primary' }}"/><button action="state" state="n_dir" value="owed" label="Owed to me" variant="{{ state.n_dir == 'owed' ? 'primary' : 'plain' }}"/></row>
    <input bind="n_who" label="Other side (a contact's name — a new one is made)"/>
    <input bind="n_what" label="What for"/>
    <grid cols=2 gap=2 min=150>
      <input bind="n_amount" type=number label="Amount"/>
      <input bind="n_installment" type=number label="Instalment a month"/>
      <input bind="n_due" type=date label="Next due"/>
    </grid>
    <row gap=2>
      <button run="finances.add-debt" with="dir={{ state.n_dir }}, who={{ state.n_who }}, what={{ state.n_what }}, amount={{ state.n_amount }}, installment={{ state.n_installment }}, due={{ state.n_due }}" done="Added." then="addopen=" emit="debt-changed" label="Add" variant=primary/>
    </row>
  </col>
</dialog>
`;
  // before the closing of the data branch ({{/if}} of "not data.app")
  const at = s.lastIndexOf("{{/if}}");
  if (at < 0) throw new Error("debts view: no end of the loading branch");
  s = s.slice(0, at) + dialogs + "\n{{/if}}\n" + s.slice(at);
  return s;
}
