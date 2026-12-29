import { toVercelHandler } from "./_bridge.js";
import { onRequest } from "../functions/api/fetch-site.js";
export default toVercelHandler(onRequest);
