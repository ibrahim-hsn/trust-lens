import { toVercelHandler } from "./_bridge.js";
import { onRequest } from "../functions/api/explain.js";
export default toVercelHandler(onRequest);
