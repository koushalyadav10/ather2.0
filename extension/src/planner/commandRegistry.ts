export type OfflineIntentId =
  | "CONTROL_STOP"
  | "CONTROL_REPEAT"
  | "READ_INFO"
  | "TAB_NEW"
  | "TAB_CLOSE"
  | "HISTORY_BACK"
  | "HISTORY_FORWARD"
  | "NAVIGATE"
  | "PRESS_KEY"
  | "SCROLL"
  | "SEARCH"
  | "DROPDOWN_SELECT"
  | "FORM_FILL"
  | "TYPE_FOCUSED"
  | "CLICK_TARGET";

export interface CommandSpec {
  id: OfflineIntentId;
  description: string;
  examples: string[];
  requiresConfirmation?: boolean;
}

export const COMMAND_REGISTRY: Record<OfflineIntentId, CommandSpec> = {
  CONTROL_STOP: {
    id: "CONTROL_STOP",
    description: "Stop active automation or voice session.",
    examples: ["Stop automation", "Stop", "Band kro"],
  },
  CONTROL_REPEAT: {
    id: "CONTROL_REPEAT",
    description: "Repeat the previous executed command.",
    examples: ["Repeat last command", "Repeat previous command", "Dobara kro"],
  },
  READ_INFO: {
    id: "READ_INFO",
    description: "Inspect visible interactive fields on the active page.",
    examples: ["Tell me what fields are visible"],
  },
  TAB_NEW: {
    id: "TAB_NEW",
    description: "Open a new browser tab.",
    examples: ["Open new tab", "Open a new tab", "Naya tab kholo"],
  },
  TAB_CLOSE: {
    id: "TAB_CLOSE",
    description: "Close the currently active browser tab.",
    examples: ["Close this tab", "Close current tab", "Tab band kro"],
    requiresConfirmation: true,
  },
  HISTORY_BACK: {
    id: "HISTORY_BACK",
    description: "Navigate back in tab history.",
    examples: ["Go back", "Back", "Peeche jao"],
  },
  HISTORY_FORWARD: {
    id: "HISTORY_FORWARD",
    description: "Navigate forward in tab history.",
    examples: ["Go forward", "Forward", "Aage jao"],
  },
  NAVIGATE: {
    id: "NAVIGATE",
    description: "Navigate the active tab to a known site or safe http/https URL.",
    examples: ["Open YouTube", "Go to github.com", "Open https://example.com"],
  },
  PRESS_KEY: {
    id: "PRESS_KEY",
    description: "Press a keyboard key (e.g., Enter).",
    examples: ["Press Enter", "Enter dabao"],
    requiresConfirmation: true,
  },
  SCROLL: {
    id: "SCROLL",
    description: "Scroll the active viewport up or down.",
    examples: ["Scroll down", "Scroll up", "Thoda neeche scroll karo", "Scroll 501"],
  },
  SEARCH: {
    id: "SEARCH",
    description: "Search for a query in the page search box or specified input.",
    examples: ["Search for Python tutorials", "Search bus in telemetry"],
  },
  DROPDOWN_SELECT: {
    id: "DROPDOWN_SELECT",
    description: "Click a custom/select dropdown, type a value, and press Enter.",
    examples: ["Select state as Uttar Pradesh", "City Lucknow"],
  },
  FORM_FILL: {
    id: "FORM_FILL",
    description: "Type text into a labeled form input or textarea.",
    examples: ["Fill my first name as Koushal", "Address Khalilabad kar do"],
  },
  TYPE_FOCUSED: {
    id: "TYPE_FOCUSED",
    description: "Type text directly into the currently focused element.",
    examples: ["Type Hello World"],
  },
  CLICK_TARGET: {
    id: "CLICK_TARGET",
    description: "Click a visible button, link, checkbox, radio, or tab.",
    examples: ["Click login", "Select Male", "Sports aur Reading choose karo"],
  },
};

export const KNOWN_SITES: Record<string, string> = {
  youtube: "https://www.youtube.com",
  whatsapp: "https://web.whatsapp.com",
  google: "https://www.google.com",
  github: "https://github.com",
  gmail: "https://mail.google.com",
  wikipedia: "https://www.wikipedia.org",
  demoqa: "https://demoqa.com/automation-practice-form",
  amazon: "https://www.amazon.in",
  flipkart: "https://www.flipkart.com",
  chatgpt: "https://chatgpt.com",
  instagram: "https://www.instagram.com",
  facebook: "https://www.facebook.com",
  twitter: "https://x.com",
  x: "https://x.com",
  netflix: "https://www.netflix.com",
  spotify: "https://open.spotify.com",
  stackoverflow: "https://stackoverflow.com",
  linkedin: "https://www.linkedin.com",
  reddit: "https://www.reddit.com",
};

export const FIELD_ALIASES: Record<string, string> = {
  "first name": "first name",
  "first time": "first name",
  fname: "first name",
  "last name": "last name",
  "last time": "last name",
  "second name": "last name",
  "seconde name": "last name",
  surname: "last name",
  "family name": "last name",
  lname: "last name",
  "full name": "name",
  name: "name",
  "current address": "current address",
  "permanent address": "permanent address",
  address: "address",
  "email id": "email",
  "email address": "email",
  "e-mail": "email",
  email: "email",
  "mobile number": "mobile",
  "phone number": "mobile",
  "contact number": "mobile",
  mobile: "mobile",
  phone: "mobile",
  "date of birth": "date of birth",
  "birth date": "date of birth",
  dob: "date of birth",
  subjects: "subjects",
  "subject name": "subjects",
  "subjects name": "subjects",
  subject: "subjects",
  username: "username",
  "user name": "username",
  search: "search",
  "registration number": "registration",
  "registration no": "registration",
  "reg no": "registration",
  "reg number": "registration",
  registration: "registration",
  "roll number": "roll",
  "roll no": "roll",
  "enrollment number": "enrollment",
  "pin code": "pin",
  pincode: "pin",
  college: "college",
  university: "university",
  company: "company",
  organization: "organization",
  course: "course",
  branch: "branch",
  department: "department",
  cgpa: "cgpa",
  percentage: "percentage",
  age: "age",
};

export const KNOWN_TEXT_FIELD_KEYS = Object.keys(FIELD_ALIASES).sort((a, b) => b.length - a.length);

export const KNOWN_FIELD_RE_PART = [
  ...KNOWN_TEXT_FIELD_KEYS,
  "state",
  "city",
  "gender",
  "hobbies",
  "hobby",
]
  .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|");
