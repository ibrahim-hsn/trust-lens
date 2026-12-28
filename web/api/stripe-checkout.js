import { toVercelHandler } from "./_bridge.js";
import { onRequest } from "../functions/api/stripe-checkout.js";
export default toVercelHandler(onRequest);
