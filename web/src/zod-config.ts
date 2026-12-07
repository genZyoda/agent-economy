// Imported before anything else: Zod would otherwise probe whether it may
// compile parsers from strings the first time any schema parses (and the
// Worker's models parse some as they load). The page's CSP and Trusted Types
// forbid that, so tell Zod not to ask.
import { z } from "zod";

z.config({ jitless: true });
