// Makes the pair of keys for pop-up notices. Run once and put both in .env. Changing them later means everyone must turn pop-ups on again.
import { newPushKeys } from "../src/notices/push.ts";
const k = newPushKeys();
console.log(`VAPID_PUBLIC_KEY=${k.publicKey}\nVAPID_PRIVATE_KEY=${k.privateKey}`);
