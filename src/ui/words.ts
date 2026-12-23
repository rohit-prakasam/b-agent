import type { Goal, Operation, Status } from "../core/types.js";

const VERB: Record<Operation, string> = {
  READ: "Find", DOWNLOAD: "Download", SELECT_ITEM: "Add to cart", UPDATE_PROFILE: "Update", OPEN_DRAFT: "Draft", REGISTER_COURSE: "Register for",
  DROP_COURSE: "Drop", PAY_FEE: "Pay", SUBMIT_LEAVE: "Submit leave:", REACH_PAYMENT: "Go to payment for", SUBMIT_FORM: "Fill and submit",
  SEND_EMAIL: "Write and send", CREATE_EVENT: "Add to calendar:", OPEN_TICKET: "Send", PAY_BILL: "Go to payment for", CANCEL_SUBSCRIPTION: "Cancel subscription:",
};
export const goalText = (g: Pick<Goal, "operation" | "resource">): string => `${VERB[g.operation]} ${g.resource}`;

export const STATUS_TEXT: Record<Status, string> = {
  RUNNING: "Working", NEEDS_LOGIN: "Your turn: sign in", NEEDS_OTP: "Your turn: enter the code", NEEDS_CAPTCHA: "Your turn: complete the check", NEEDS_DETAILS: "Your turn: add details",
  NEEDS_APPROVAL: "Waiting for your approval", NEEDS_PRESS: "Your turn: press the highlighted button", AT_PAYMENT: "At payment. Pay yourself.", CHECKING: "Checking the result with the site",
  DONE: "Done", NOT_DONE: "Not done", UNKNOWN: "Could not confirm. Check before trying again.",
};
const REASON: Record<string, string> = {
  VERIFIED: "The site confirms it.", FOUND: "Found on the page.", ALREADY_DONE: "This was already done.", APPLIED: "The site shows the change.", NOT_APPLIED: "The site did not accept it.",
  USER_REFUSED: "You chose not to continue.", PREREQUISITE_FAILED: "The site shows that a requirement is not met or no seats are left.", PENDING_EFFECT: "An earlier attempt is still unconfirmed. Open History to resolve it.",
  PROFILE_DENIED: "The assistant never makes payments.", DEPENDENCY_FAILED: "An earlier step did not finish.", NOT_FOUND: "The page does not show this.", NO_EVIDENCE: "There is no proof on the page.",
  CHECK_YOURSELF: "The site gave no clear result.", UNKNOWN: "The site gave no clear result.", PAYMENT_PAGE: "The payment page is open.",
  STOPPED: "You stopped the task.", USER_STOPPED: "You stopped the task.", STEP_LIMIT: "The step limit was reached.", TIME_LIMIT: "The time limit was reached.", TOKEN_LIMIT: "The model usage limit was reached.",
  NO_PROGRESS: "The assistant could not find a safe next step.", LEFT_APPROVED_SITE: "The page moved to a site you have not approved.", NO_SITE_ACCESS: "The assistant has no access to this site.", TAB_CLOSED: "The tab was closed.",
  PAGE_KEEPS_CHANGING: "The page keeps changing.", PAGE_NOT_READABLE: "This page cannot be read.", MODEL_AUTH: "The model provider rejected the key.", MODEL_RATE_LIMIT: "The model provider is limiting requests. Try later.",
  MODEL_NETWORK: "The model provider could not be reached.", MODEL_TIMEOUT: "The model took too long, twice. Nothing was sent. Try again or choose a faster model.", MODEL_REFUSED: "The model declined this request.", MODEL_TRUNCATED: "The model's answer was cut off.",
  MODEL_BAD_OUTPUT: "The model did not give a usable answer.", MODEL_REJECTED: "The provider rejected the request. Check the model name.", MODEL_UNAVAILABLE: "The model provider is unavailable.", PREREQUISITE_UNKNOWN: "The page does not show whether the requirements are met.",
};
export const reasonText = (r: string): string => REASON[r] ?? (r ? "Something went wrong. Nothing will be repeated." : "");
export const nameText = (k: string): string => { const s = k.replace(/([A-Z])/g, " $1").toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1); };
export const mask = (v: string): string => (v.length < 4 ? "••••" : `${v[0]}••••${v.slice(-2)}`);
