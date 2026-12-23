export type Operation =
  | "READ" | "DOWNLOAD" | "SELECT_ITEM" | "UPDATE_PROFILE" | "OPEN_DRAFT"
  | "REGISTER_COURSE" | "DROP_COURSE" | "PAY_FEE" | "SUBMIT_LEAVE"
  | "REACH_PAYMENT" | "SUBMIT_FORM"
  | "SEND_EMAIL" | "CREATE_EVENT" | "OPEN_TICKET" | "PAY_BILL" | "CANCEL_SUBSCRIPTION";

export const OPERATIONS: readonly Operation[] = [
  "READ", "DOWNLOAD", "SELECT_ITEM", "UPDATE_PROFILE", "OPEN_DRAFT",
  "REGISTER_COURSE", "DROP_COURSE", "PAY_FEE", "SUBMIT_LEAVE",
  "REACH_PAYMENT", "SUBMIT_FORM",
  "SEND_EMAIL", "CREATE_EVENT", "OPEN_TICKET", "PAY_BILL", "CANCEL_SUBSCRIPTION",
];

export const NEEDS_APPROVAL: ReadonlySet<Operation> = new Set<Operation>([
  "REGISTER_COURSE", "DROP_COURSE", "PAY_FEE", "SUBMIT_LEAVE",
  "REACH_PAYMENT", "SUBMIT_FORM",
  "SEND_EMAIL", "CREATE_EVENT", "OPEN_TICKET", "PAY_BILL", "CANCEL_SUBSCRIPTION",
]);

/** These end at the payment page. The user pays there. */
export const PAYMENT_OPERATIONS: ReadonlySet<Operation> = new Set<Operation>(["REACH_PAYMENT", "PAY_BILL"]);
/** These send one form. An old message on the page never proves that it was sent. */
export const SENDS_FORM: ReadonlySet<Operation> = new Set<Operation>(["SUBMIT_FORM", "SUBMIT_LEAVE", "SEND_EMAIL", "CREATE_EVENT", "OPEN_TICKET"]);

/** Details of a person or account that may be saved and used again in these tasks. */
const REUSABLE = /^(fullName|firstName|lastName|email|phone|address|city|pinCode|dateOfBirth|consumerNumber|customerId|vehicleNumber)$/;
/** An email text, a meeting date or an amount belongs to one task. It is never saved or used again. */
export const isOneTime = (op: Operation, name: string): boolean =>
  (op === "SEND_EMAIL" || op === "OPEN_DRAFT" || op === "CREATE_EVENT" || op === "OPEN_TICKET" || op === "PAY_BILL" || op === "SUBMIT_LEAVE") && !REUSABLE.test(name);

/**
 * What the planner wants to do next.
 * Supporting steps (open, choose, fill) prepare the goal. Only `act` performs it.
 */
export type Step = "open" | "choose" | "fill" | "act" | "finish";
export const STEPS: readonly Step[] = ["open", "choose", "fill", "act", "finish"];

export type Evidence = "L1" | "L2" | "L3";
export type Verdict = "ALLOW" | "REQUEST_RELEASE" | "CONFIRM" | "REFRESH" | "HAND_OFF" | "DENY";
export type PrivacyMode = "strict" | "standard";
export type ProfileName = "general" | "ps11";

/** Effect of a control, established by trusted code and never by the model. */
export type ControlEffect =
  | "none"           // reading or following a plain link
  | "reversible"     // choosing, filling, searching, closing a popup
  | "consequential"  // submits or changes something
  | "forbidden"      // credentials, card data or an effect outside the goal
  | "unknown";

export interface Goal {
  readonly goalId: string;
  readonly operation: Operation;
  readonly resource: string;
  readonly constraints: readonly string[];
  readonly dependsOn: readonly string[];
  /** Values stated by the user. The planner refers to them by name only. */
  readonly params: Readonly<Record<string, string>>;
}

export interface Proposal {
  readonly goalId: string;
  readonly step: Step;
  readonly operation: Operation;
  readonly resource: string;
  readonly controlRef: string | null;
  /** `goal.<name>` or `profile.<name>`. A literal value cannot be expressed. */
  readonly valueRef: string | null;
  readonly evidenceRefs: readonly string[];
  readonly viewId: string;
}

export interface Context {
  readonly currentView: string;
  readonly originOk: boolean;
  readonly accountOk: boolean;
  readonly servicesOk: boolean;
  readonly evidence: Evidence;
  readonly controlEffect: ControlEffect;
  /** null means unknown. */
  readonly prerequisites: Readonly<Record<string, boolean | null>>;
  readonly deniedByProfile: boolean;
  readonly releaseNeeded: boolean;
  readonly releaseGranted: boolean;
  readonly unresolvedWrite: boolean;
  /** False if any action value came only from page text. */
  readonly valuesTrusted: boolean;
  readonly pageQuarantined: boolean;
  /** Can this driver check the request before it leaves? */
  readonly requestInspectable: boolean;
}

export interface Decision {
  readonly verdict: Verdict;
  readonly reason: string;
}

export type OperationState =
  | "PREPARED" | "AWAITING_APPROVAL" | "APPROVED" | "HANDED_OVER" | "PENDING"
  | "UNKNOWN" | "VERIFIED" | "NOT_APPLIED" | "REFUSED" | "CANCELLED";

export type Status =
  | "RUNNING" | "NEEDS_LOGIN" | "NEEDS_OTP" | "NEEDS_CAPTCHA" | "NEEDS_DETAILS"
  | "NEEDS_APPROVAL" | "NEEDS_PRESS" | "AT_PAYMENT" | "CHECKING"
  | "DONE" | "NOT_DONE" | "UNKNOWN";

// ---- page observation (local, never sent as is)

export interface FormInfo {
  readonly method: "get" | "post" | "dialog";
  readonly action: string;
  readonly fieldNames: readonly string[];
  /** Local digest input for detecting edits after approval. Never leaves the device. */
  readonly valuesKey: string;
  /** True when page script handles submission, so the destination is unknown. */
  readonly scripted: boolean;
}

export type ControlKind =
  | "link" | "button" | "submit" | "text" | "select" | "checkbox" | "radio" | "file" | "secret";

export interface ControlInfo {
  readonly ref: string;
  readonly kind: ControlKind;
  readonly label: string;
  readonly enabled: boolean;
  /** Visible and not covered at its centre point. */
  readonly reachable: boolean;
  readonly filled: boolean;
  readonly required: boolean;
  readonly name: string;
  readonly autocomplete: string;
  /** Input type for text fields, such as "date". */
  readonly format?: string;
  readonly options: readonly string[];
  readonly href: string | null;
  readonly recordRef: string | null;
  readonly form: FormInfo | null;
}

export interface RecordInfo {
  readonly ref: string;
  readonly heading: string;
  readonly text: string;
  readonly cells: Readonly<Record<string, string>>;
  /** A plain box, not a marked-up list entry. Its text stays on this device. */
  readonly plain?: boolean;
}

export interface PageSignals {
  readonly login: boolean;
  readonly otp: boolean;
  readonly captcha: boolean;
  readonly payment: boolean;
}

export interface Snapshot {
  readonly viewId: string;
  readonly url: string;
  readonly title: string;
  readonly headings: readonly string[];
  readonly controls: readonly ControlInfo[];
  readonly records: readonly RecordInfo[];
  readonly texts: readonly string[];
  /** Text present in the page but not visible to a person. Scanned, never sent. */
  readonly hiddenTexts: readonly string[];
  /** The main content as a person reads it, one line for each fact. Used for answers on this device, never sent. */
  readonly lines?: readonly string[];
  readonly signals: PageSignals;
  readonly unsupported: readonly string[];
}
