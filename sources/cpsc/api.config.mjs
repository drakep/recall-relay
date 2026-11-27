// CPSC Recall Desk: the CPSC recalls API wrapped as an open agentic site.
// The agentic-api-site package turns this file into the page, the actions, the bridge
// and the published agent network. Endpoints only read public data.
import { searchCpsc, SOURCES } from "./shared/recall-core.mjs";

export default {
  network: "cpsc_recalls",
  frontAgent: "cpsc_recall_desk",
  brand: "CPSC Recall Desk",
  title: "CPSC Recall Desk",
  tagline: "Consumer product recalls from the U.S. Consumer Product Safety Commission, searchable by people and by agents.",
  agentDescription: "Searches U.S. CPSC consumer product recalls (toys, baby gear, furniture, appliances, electronics, sporting goods) and answers with the recall title, date, hazard, remedy and official CPSC link.",
  kinds: "consumer product recalls from the U.S. CPSC: toys, baby and nursery gear, furniture, appliances, electronics, tools and sporting goods",
  theme: { primary: "#9f1d20", accent: "#7a1518", tint: "#fbf1f0" },
  source: {
    name: SOURCES.cpsc.name,
    api: SOURCES.cpsc.api,
    docs: SOURCES.cpsc.docs,
    homepage: "https://www.cpsc.gov/Recalls",
  },
  sampleQueries: [
    "Are there recalls for Graco high chairs?",
    "Show recent dresser tip-over recalls.",
    "Has the Fisher-Price Rock 'n Play sleeper been recalled?",
    "Is my 2019 Honda Civic recalled?",
  ],
  cannot: [
    "vehicle, tire or car seat recalls handled by NHTSA",
    "food, drug, cosmetic or medical device recalls handled by the FDA",
    "telling anyone a product is safe",
    "filing a report or a refund claim",
  ],
  howToWork: [
    "Search with website_search_recalls. Put the product type in product (one or two words, such as \"high chair\") and the brand or firm in brand when the visitor names one.",
    "If a search finds nothing, try once more with a shorter or more general product word.",
    "List at most 5 recalls, the best matches first, each with its title, date, hazard, remedy and its url as a link.",
  ],
  examples: [
    { label: "Graco high chairs", args: { product: "high chair", brand: "graco" } },
    { label: "Dresser tip-overs", args: { product: "dresser" } },
    { label: "Baby loungers", args: { product: "lounger" } },
  ],
  endpoints: [
    {
      name: "search_recalls",
      label: "Search CPSC recalls",
      description: "Search U.S. CPSC consumer product recalls by product words and/or brand. Changes nothing. Returns ranked recalls with title, date, products, firms, hazard, remedy, the official cpsc.gov url, and the exact API query_urls used. Call it before answering any question about a recall.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          product: { type: "string", maxLength: 60, title: "Product", description: "Product type words that appear in the product name, such as \"high chair\", \"dresser\" or \"space heater\"." },
          brand: { type: "string", maxLength: 60, title: "Brand or firm", description: "Brand or company name that appears in the recall title, such as \"Graco\"." },
          years: { type: "integer", minimum: 1, maximum: 40, default: 15, title: "Years back", description: "How many years back to search. Default 15." },
          limit: { type: "integer", minimum: 1, maximum: 25, default: 8, title: "Max results", description: "How many recalls to return. Default 8." },
        },
      },
      execute: (args) => searchCpsc({ limit: 8, ...args }),
    },
  ],
};
