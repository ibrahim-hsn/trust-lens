import { toVercelHandler } from "./_bridge.js";
import { onRequest } from "../functions/api/auth.js";
export default toVercelHandler(onRequest);
