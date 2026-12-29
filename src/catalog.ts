// The list of providers and their models: the shape of src/catalog.json, which tools/catalog.ts writes from models.dev.
// routes.ts turns an entry into a model that can answer.

export interface CatalogModel {
  id: string;
  /** Shown to people; the id when missing. */
  name?: string;
  /** Tokens it can read in all, and write in one answer. */
  context?: number;
  output?: number;
  tools?: true;
  /** What it reads besides text: "image", "pdf", "audio", "video". */
  input?: string[];
  /** false: it refuses a temperature. */
  temperature?: false;
  /** Costs nothing at this provider (limits may apply). false: it does, though its name says it's free. */
  free?: boolean;
  /** How its thinking is set: named efforts, a budget of tokens [least, most], or only on and off. */
  thinking?: { efforts?: string[]; budget?: [number, number]; toggle?: true };
  /** When it differs from its provider's: the API it answers on, and the address. */
  npm?: string;
  api?: string;
}

export interface CatalogProvider {
  id: string;
  name: string;
  /** The AI SDK package that talks to it: what tells which API it speaks. */
  npm: string;
  /** Its address; may hold ${NAMES} of env to fill in. Missing: the one its package knows. */
  api?: string;
  /** The names of its key and other settings, as environment variables. */
  env: string[];
  /** Where its documentation is. */
  doc?: string;
  models: CatalogModel[];
}

export interface Catalog {
  /** The day it was taken from models.dev, YYYY-MM-DD. */
  updated: string;
  providers: CatalogProvider[];
}
