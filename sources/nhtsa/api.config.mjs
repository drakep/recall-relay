// Vehicle Recall Desk: NHTSA's recalls API as an open agentic site.
import { searchNhtsa, SOURCES } from "./shared/recall-core.mjs";

export default {
  network: "nhtsa_recalls",
  frontAgent: "vehicle_recall_desk",
  brand: "Vehicle Recall Desk",
  title: "Vehicle Recall Desk",
  tagline: "Vehicle safety recalls from the U.S. National Highway Traffic Safety Administration, by make, model and year, for people and agents.",
  agentDescription: "Lists U.S. NHTSA safety recalls for a vehicle by make, model and model year, with the component, the risk, the remedy, park-it warnings and the official NHTSA link.",
  kinds: "vehicle safety recalls from U.S. NHTSA for cars, trucks, SUVs, motorcycles and RVs, by make, model and model year",
  theme: { primary: "#1f4b99", accent: "#173a78", tint: "#eef2fa" },
  source: {
    name: SOURCES.nhtsa.name,
    api: SOURCES.nhtsa.api,
    docs: SOURCES.nhtsa.docs,
    homepage: "https://www.nhtsa.gov/recalls",
  },
  sampleQueries: [
    "Is my 2019 Toyota RAV4 recalled?",
    "Any recalls on a 2018 Honda Accord?",
    "Do I need to park my 2017 Chevrolet Bolt outside?",
    "Is my Graco high chair recalled?",
  ],
  cannot: [
    "looking up a single vehicle by VIN (use nhtsa.gov/recalls with the VIN)",
    "consumer product, food or drug recalls",
    "booking a repair",
  ],
  howToWork: [
    "Call website_vehicle_recalls with make, model and model year. If any is missing, ask for it.",
    "Lead with any park-it or park-outside warning. Then list each recall with its campaign number, component, the risk, the remedy and its url as a link.",
    "Say the list is for the model, not the visitor's VIN, and that nhtsa.gov/recalls checks a VIN for unrepaired recalls.",
  ],
  examples: [
    { label: "2019 Toyota RAV4", args: { make: "toyota", model: "rav4", year: 2019 } },
    { label: "2018 Honda Accord", args: { make: "honda", model: "accord", year: 2018 } },
    { label: "2017 Chevrolet Bolt", args: { make: "chevrolet", model: "bolt ev", year: 2017 } },
  ],
  endpoints: [
    {
      name: "vehicle_recalls",
      label: "Vehicle recalls",
      description: "List U.S. NHTSA safety recalls for one vehicle make, model and model year. Changes nothing. Returns each recall with campaign id, manufacturer, component, summary, consequence (hazard), remedy, park_it and park_outside flags, the official nhtsa.gov url, and the exact API query_urls used.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["make", "model", "year"],
        properties: {
          make: { type: "string", minLength: 2, maxLength: 40, title: "Make", description: "Vehicle make, such as \"toyota\"." },
          model: { type: "string", minLength: 1, maxLength: 40, title: "Model", description: "Vehicle model, such as \"rav4\"." },
          year: { type: "integer", minimum: 1950, maximum: 2030, title: "Model year", description: "Model year, such as 2019." },
        },
      },
      execute: (args) => searchNhtsa(args),
    },
  ],
};
