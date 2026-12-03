import { z } from "zod";
import { AddressSchema } from "../../lib/schemas.js";

/** The Account (not the owner's EOA) the agent will be approved for on Hyperliquid. */
export const CreateAgentBodySchema = z.strictObject({ accountAddress: AddressSchema });
