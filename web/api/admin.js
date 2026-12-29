import { toVercelHandler } from "./_bridge.js";
import { onRequest } from "../functions/api/admin.js";
export default toVercelHandler(onRequest);
