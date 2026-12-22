import { z } from "zod";

export interface WebAgentProperty {
  type: "string" | "number" | "boolean";
  description?: string;
  enum?: Array<string | number>;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
}

export interface WebAgentToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, WebAgentProperty>;
    required: string[];
    additionalProperties: false;
  };
}

function propertySchema(property: WebAgentProperty): z.ZodTypeAny {
  let schema: z.ZodTypeAny;
  if (property.type === "string") {
    schema = property.maxLength === undefined ? z.string() : z.string().max(property.maxLength);
  } else if (property.type === "number") {
    let number = z.number().finite();
    if (property.minimum !== undefined) number = number.min(property.minimum);
    if (property.maximum !== undefined) number = number.max(property.maximum);
    schema = number;
  } else if (property.type === "boolean") {
    schema = z.boolean();
  } else {
    throw new Error("Unsupported Web Agent property type. Update the schema adapter before syncing the catalog.");
  }
  if (property.enum) {
    const choices = property.enum.map(value => z.literal(value));
    if (!choices.length) throw new Error("Web Agent enums must have at least one choice.");
    const allowed = choices.length === 1 ? choices[0] : z.union([choices[0], choices[1], ...choices.slice(2)]);
    schema = schema.and(allowed);
  }
  return property.description ? schema.describe(property.description) : schema;
}

export function webAgentInputShape(definition: WebAgentToolDefinition): z.ZodRawShape {
  return Object.fromEntries(Object.entries(definition.inputSchema.properties).map(([key, property]) => {
    const schema = propertySchema(property);
    return [key, definition.inputSchema.required.includes(key) ? schema : schema.optional()];
  }));
}
