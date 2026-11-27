// FDA Recall Desk: openFDA food, drug and device enforcement reports as an open agentic site.
import { searchOpenFda, SOURCES } from "./shared/recall-core.mjs";

const categoryEndpoint = (category, label, examples) => ({
  name: `search_${category}_recalls`,
  label,
  description: `Search FDA ${category} enforcement reports (recalls) through openFDA by product or firm words. Changes nothing. Returns ranked recalls with firm, product description, recall date, reason, classification, status, a record url on api.fda.gov, and the exact API query_urls used. ${examples}`,
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["terms"],
    properties: {
      terms: { type: "string", minLength: 2, maxLength: 80, title: "Product or firm words", description: "Words from the product description or firm name, such as a brand plus product type. All words must match, so use 1 to 3 words." },
      years: { type: "integer", minimum: 1, maximum: 20, default: 10, title: "Years back", description: "How many years back to search. Default 10." },
      limit: { type: "integer", minimum: 1, maximum: 25, default: 8, title: "Max results", description: "How many recalls to return. Default 8." },
    },
  },
  execute: (args) => searchOpenFda({ limit: 8, ...args, category }),
});

export default {
  network: "openfda_recalls",
  frontAgent: "fda_recall_desk",
  brand: "FDA Recall Desk",
  title: "FDA Recall Desk",
  tagline: "Food, drug and medical device recalls from FDA enforcement reports via openFDA, searchable by people and by agents.",
  agentDescription: "Searches FDA enforcement reports (food, drug and medical device recalls) through openFDA and answers with the firm, product, reason, classification, date and a link to the official record.",
  kinds: "FDA recalls from openFDA enforcement reports: foods and beverages, human and animal drugs, and medical devices",
  theme: { primary: "#14506e", accent: "#0f3d54", tint: "#eef5f9" },
  source: {
    name: SOURCES.openfda.name,
    api: SOURCES.openfda.api,
    docs: SOURCES.openfda.docs,
    homepage: "https://www.fda.gov/safety/recalls-market-withdrawals-safety-alerts",
  },
  sampleQueries: [
    "Has Jif peanut butter been recalled?",
    "Any recalls of children's Tylenol?",
    "Are there recalls for Philips CPAP machines?",
    "Is my stroller recalled?",
  ],
  cannot: [
    "consumer product recalls such as toys, furniture or strollers, which the CPSC handles",
    "vehicle recalls, which NHTSA handles",
    "medical advice, or telling anyone a product is safe to use",
  ],
  howToWork: [
    "Pick the category: website_search_food_recalls for foods and drinks, website_search_drug_recalls for medicines and supplements, website_search_device_recalls for medical devices. If unsure, search more than one.",
    "Search with 1 to 3 words: the brand plus the product type works best. If nothing is found, retry once with fewer words.",
    "List at most 5 recalls, the best matches first, each with firm, product, reason, classification, recall date and its url as a link. Add that openFDA data is not validated and FDA recalls are listed by recall number.",
  ],
  examples: [
    { endpoint: "search_food_recalls", label: "Jif peanut butter", args: { terms: "jif peanut butter" } },
    { endpoint: "search_drug_recalls", label: "Eye drops", args: { terms: "eye drops" } },
    { endpoint: "search_device_recalls", label: "Philips CPAP", args: { terms: "philips cpap" } },
  ],
  endpoints: [
    categoryEndpoint("food", "Food recalls", "Use for foods, drinks, supplements sold as food, and pet food."),
    categoryEndpoint("drug", "Drug recalls", "Use for medicines, over-the-counter products, eye drops and sanitizers."),
    categoryEndpoint("device", "Device recalls", "Use for medical devices such as CPAP machines, glucose meters, thermometers and pumps."),
  ],
};
