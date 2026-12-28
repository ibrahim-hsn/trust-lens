import { toVercelHandler } from "./_bridge.js";
import { onRequest } from "../functions/api/stripe-webhook.js";
export const config = { api: { bodyParser: false } };
export default toVercelHandler(onRequest);
