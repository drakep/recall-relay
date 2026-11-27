// Registers the hub page's operations as website_* tools for the Recall Relay assistant.
// The page's own buttons and these tools call the same Hub.page methods.
import { Hub } from "./app.mjs";

class SiteActions {
  static registerActions(actions) {
    actions.register({
      name: "get_inventory",
      description: "Read the household inventory on this page (one item per line), its version, the recall source sites with their network and page links, and the latest no-key check results if the visitor ran one. Changes nothing. Call it at the start of every turn that is about the visitor's items: the visitor can also edit the page.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => Hub.page.getState(),
    });
    actions.register({
      name: "classify_items",
      description: "For each item, decide which recall source sites cover it (CPSC for consumer products, FDA for food, drugs and medical devices, NHTSA for vehicles), the FDA category and the best search words. Changes nothing. Leave items empty to classify the whole inventory.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          items: { type: "array", maxItems: 40, items: { type: "string", minLength: 2, maxLength: 120 }, description: "Items to classify. Leave out to use the inventory on the page." },
        },
      },
      execute: (args) => Hub.page.classify(args.items),
    });
    actions.register({
      name: "add_items",
      description: "Call it only when the visitor asks to add items to their inventory. Appends items to the inventory list on this page, skipping duplicates; the visitor can edit or remove them on the page. Returns the updated inventory, or ok false with a reason.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["items"],
        properties: {
          items: { type: "array", minItems: 1, maxItems: 30, items: { type: "string", minLength: 2, maxLength: 120 }, description: "Product names, such as \"Graco high chair\" or \"2019 Toyota RAV4\"." },
        },
      },
      execute: (args) => Hub.page.addItems(args.items),
    });
  }
}

export const registerActions = SiteActions.registerActions;
