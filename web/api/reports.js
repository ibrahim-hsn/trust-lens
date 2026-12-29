import { toVercelHandler } from "./_bridge.js";
import { onRequest } from "../functions/api/reports.js";
export default toVercelHandler(onRequest);
