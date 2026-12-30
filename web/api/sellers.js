import { toVercelHandler } from "./_bridge.js";
import { onRequest } from "../functions/api/sellers.js";
export default toVercelHandler(onRequest);
