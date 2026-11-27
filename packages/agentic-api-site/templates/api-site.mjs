// The page of an API site built by agentic-api-site. It renders a search form for each
// endpoint from its JSON Schema and shows results. The visitor's forms and the
// assistant's website_* tools call the same ApiSite.page.run(), so both follow one set of
// rules and the page always shows what the assistant last looked up.
import config from "./api.config.mjs";

export class ApiSite {
  constructor(doc) {
    this.doc = doc;
    this.version = 0;
    this.last = null;
    this.active = config.endpoints[0].name;
  }

  endpoint(name) {
    return config.endpoints.find((e) => e.name === name);
  }

  /** Plain JSON copy of what the page shows. */
  getState() {
    return JSON.parse(JSON.stringify({
      site: config.title,
      version: this.version,
      endpoints: config.endpoints.map((e) => e.name),
      last_search: this.last,
    }));
  }

  /**
   * Run an endpoint, show the result on the page and return it.
   * Refuses unknown endpoints by returning {ok:false}. Network errors are thrown, which
   * the runtime reports to the agent as a failed read.
   */
  async run(name, args = {}, { from = "page" } = {}) {
    const endpoint = this.endpoint(name);
    if (!endpoint) return { ok: false, reason: `Unknown search: ${name}` };
    this.setBusy(true, endpoint.label);
    try {
      const result = await endpoint.execute(args);
      this.version += 1;
      this.last = { endpoint: name, args, from, ok: result.ok !== false, count: result.results?.length || 0 };
      this.render(endpoint, args, result, from);
      return result;
    } catch (error) {
      this.renderError(endpoint, error);
      throw error;
    } finally {
      this.setBusy(false);
    }
  }

  // ------------------------------------------------------------------ DOM

  $(sel) {
    return this.doc.querySelector(sel);
  }

  el(tag, attrs = {}, ...kids) {
    const node = this.doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? "" : String(v));
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined || kid === false) continue;
      node.append(typeof kid === "string" ? this.doc.createTextNode(kid) : kid);
    }
    return node;
  }

  mount() {
    const tabs = this.$("#api-tabs");
    const forms = this.$("#api-forms");
    if (!tabs || !forms) return;
    config.endpoints.forEach((endpoint, i) => {
      const tab = this.el("button", {
        type: "button", role: "tab", id: `tab-${endpoint.name}`, class: "api-tab",
        "aria-selected": i === 0 ? "true" : "false", "aria-controls": `form-${endpoint.name}`,
        onclick: () => this.select(endpoint.name),
      }, endpoint.label);
      tabs.append(tab);
      forms.append(this.formFor(endpoint, i === 0));
    });
    if (config.endpoints.length < 2) tabs.hidden = true;
    const chips = this.$("#api-examples");
    for (const ex of config.examples || []) {
      const name = ex.endpoint || config.endpoints[0].name;
      chips.append(this.el("button", {
        type: "button", class: "chip",
        onclick: () => { this.select(name); this.fill(name, ex.args); this.run(name, ex.args); },
      }, ex.label));
    }
  }

  select(name) {
    this.active = name;
    for (const e of config.endpoints) {
      const on = e.name === name;
      this.$(`#tab-${e.name}`)?.setAttribute("aria-selected", on ? "true" : "false");
      const f = this.$(`#form-${e.name}`);
      if (f) f.hidden = !on;
    }
  }

  fill(name, args) {
    const form = this.$(`#form-${name}`);
    if (!form) return;
    for (const [k, v] of Object.entries(args || {})) {
      const input = form.querySelector(`[name="${k}"]`);
      if (input) input.value = String(v);
    }
  }

  formFor(endpoint, visible) {
    const props = endpoint.inputSchema.properties || {};
    const required = new Set(endpoint.inputSchema.required || []);
    const fields = Object.entries(props).map(([key, schema]) => {
      const id = `${endpoint.name}-${key}`;
      const common = { id, name: key, "aria-describedby": `${id}-help` };
      let input;
      if (Array.isArray(schema.enum)) {
        input = this.el("select", common, ...schema.enum.map((v) => this.el("option", { value: v }, String(v))));
      } else if (schema.type === "integer" || schema.type === "number") {
        input = this.el("input", { ...common, type: "number", min: schema.minimum, max: schema.maximum, step: schema.type === "integer" ? 1 : "any", placeholder: schema.default ?? "", required: required.has(key) });
      } else {
        input = this.el("input", { ...common, type: "text", maxlength: schema.maxLength, placeholder: schema.examples?.[0] ?? "", required: required.has(key), autocomplete: "off" });
      }
      const advanced = !required.has(key) && (schema.type === "integer" || schema.type === "number");
      return this.el("div", { class: advanced ? "field field-small" : "field" },
        this.el("label", { for: id }, schema.title || key, required.has(key) ? this.el("span", { class: "req", "aria-hidden": "true" }, " *") : null),
        input,
        this.el("small", { id: `${id}-help` }, schema.description || ""));
    });
    const form = this.el("form", { id: `form-${endpoint.name}`, class: "api-form", role: "tabpanel", "aria-labelledby": `tab-${endpoint.name}`, hidden: !visible },
      this.el("div", { class: "fields" }, fields),
      this.el("button", { type: "submit", class: "primary" }, endpoint.label));
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const args = {};
      for (const [key, schema] of Object.entries(props)) {
        const raw = form.querySelector(`[name="${key}"]`).value.trim();
        if (!raw) continue;
        args[key] = schema.type === "integer" ? parseInt(raw, 10) : schema.type === "number" ? Number(raw) : raw;
      }
      this.run(endpoint.name, args).catch(() => {});
    });
    return form;
  }

  setBusy(busy, label = "") {
    const status = this.$("#api-status");
    if (status) status.textContent = busy ? `Asking ${new URL(config.source.api).host} (${label})…` : "";
    this.$("#api-results")?.setAttribute("aria-busy", busy ? "true" : "false");
  }

  renderError(endpoint, error) {
    const box = this.$("#api-results");
    if (!box) return;
    box.replaceChildren(this.el("p", { class: "error", role: "alert" }, `${endpoint.label} failed: ${error.message}. Nothing was changed. The public API may be busy; try again.`));
  }

  render(endpoint, args, result, from) {
    const box = this.$("#api-results");
    if (!box) return;
    const head = this.el("div", { class: "results-head" },
      this.el("h3", {}, result.ok === false ? "Search refused" : `${result.results.length} of ${result.total_found} recall${result.total_found === 1 ? "" : "s"}`),
      this.el("span", { class: "muted" }, from === "assistant" ? "Looked up by the assistant" : "Your search"));
    if (result.ok === false) {
      box.replaceChildren(head, this.el("p", { class: "error" }, result.reason));
      return;
    }
    const list = this.el("ol", { class: "cards" }, result.results.map((r) => this.card(r)));
    const cite = this.el("details", { class: "cite" },
      this.el("summary", {}, "Exact API queries (citations)"),
      this.el("ul", {}, (result.query_urls || []).map((u) => this.el("li", {}, this.el("a", { href: u, target: "_blank", rel: "noopener" }, u)))));
    box.replaceChildren(head, result.results.length ? list : this.el("p", { class: "empty" }, "No recall found for this search in this source. That does not mean the product is safe: try other words, or check the official site."), cite);
  }

  card(r) {
    const flags = [];
    if (r.park_it) flags.push(this.el("span", { class: "flag danger" }, "Do not drive (park it)"));
    if (r.park_outside) flags.push(this.el("span", { class: "flag danger" }, "Park outside"));
    if (r.classification) flags.push(this.el("span", { class: "flag" }, r.classification));
    if (r.status) flags.push(this.el("span", { class: "flag" }, r.status));
    const row = (label, value) => (value ? this.el("div", { class: "kv" }, this.el("dt", {}, label), this.el("dd", {}, value)) : null);
    return this.el("li", { class: "card" },
      this.el("div", { class: "card-top" },
        this.el("span", { class: "date" }, r.date || ""),
        this.el("span", { class: "rid" }, r.id),
        ...flags),
      this.el("h4", {}, r.url ? this.el("a", { href: r.url, target: "_blank", rel: "noopener" }, r.title) : r.title),
      this.el("dl", {},
        row("Products", (r.products || []).join("; ")),
        row("Hazard", r.hazard),
        row("Remedy", r.remedy),
        row("Units", r.units),
        row("Firm", (r.firms || []).join("; "))),
      r.url ? this.el("a", { class: "source-link", href: r.url, target: "_blank", rel: "noopener" }, "Official record ↗") : null);
  }

  static start() {
    ApiSite.page = new ApiSite(document);
    ApiSite.page.mount();
    return ApiSite.page;
  }
}

export { config };

if (typeof window !== "undefined" && typeof document !== "undefined" && document.querySelector("#api-forms")) {
  ApiSite.start();
}
