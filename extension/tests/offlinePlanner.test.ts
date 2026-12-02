import { afterEach, describe, expect, it, vi } from "vitest";
import { planOfflineCommand } from "../src/planner/actionMapper";
import { COMMAND_REGISTRY } from "../src/planner/commandRegistry";
import { validateSafeUrl } from "../src/planner/parameterExtractor";
import { executeBrowserLevelAction, isSafeHttpUrl } from "../src/background/index";

describe("Stage 1: Offline Command Engine", () => {
  it("supports navigation, tab management, history, typing, and control commands", () => {
    expect(planOfflineCommand("Open YouTube")).toEqual({
      ok: true,
      actions: [{ type: "NAVIGATE", url: "https://www.youtube.com" }],
    });
    expect(planOfflineCommand("Search for Python tutorials")).toEqual({
      ok: true,
      actions: [
        { type: "TYPE_INTO", target: "search", text: "Python tutorials", clear: true },
        { type: "PRESS", key: "Enter" },
      ],
    });
    expect(planOfflineCommand("Open a new tab")).toEqual({
      ok: true,
      actions: [{ type: "TAB_NEW" }],
    });
    expect(planOfflineCommand("Close the current tab")).toEqual({
      ok: true,
      actions: [{ type: "TAB_CLOSE" }],
      requiresConfirmation: true,
      approvalReasons: ["Closing the current tab may discard unsaved work"],
    });
    expect(planOfflineCommand("Go back")).toEqual({
      ok: true,
      actions: [{ type: "HISTORY_BACK" }],
    });
    expect(planOfflineCommand("Go forward")).toEqual({
      ok: true,
      actions: [{ type: "HISTORY_FORWARD" }],
    });
    expect(planOfflineCommand("Type Hello World")).toEqual({
      ok: true,
      actions: [{ type: "TYPE", text: "Hello World" }],
    });
    expect(planOfflineCommand("Stop automation")).toEqual({
      ok: true,
      actions: [],
      control: "STOP",
    });
    expect(planOfflineCommand("Repeat the previous command")).toEqual({
      ok: true,
      actions: [],
      control: "REPEAT",
    });
  });

  it("supports Hindi & Hinglish synonyms without corrupting user values", () => {
    expect(planOfflineCommand("youtube kholo")).toEqual({
      ok: true,
      actions: [{ type: "NAVIGATE", url: "https://www.youtube.com" }],
    });
    expect(planOfflineCommand("naya tab kholo")).toEqual({
      ok: true,
      actions: [{ type: "TAB_NEW" }],
    });
    expect(planOfflineCommand("peeche jao")).toEqual({
      ok: true,
      actions: [{ type: "HISTORY_BACK" }],
    });
    expect(planOfflineCommand("aage jao")).toEqual({
      ok: true,
      actions: [{ type: "HISTORY_FORWARD" }],
    });
    expect(planOfflineCommand("dobara kro")).toEqual({
      ok: true,
      actions: [],
      control: "REPEAT",
    });
    expect(planOfflineCommand("Fill my first name as Koushal Kumar")).toEqual({
      ok: true,
      actions: [{ type: "TYPE_INTO", target: "first name", text: "Koushal Kumar", clear: true }],
    });
    expect(
      planOfflineCommand("and email ID is Kaushal Kumar yadav@gmail.com gender male mobile number is 955 23625")
    ).toEqual({
      ok: true,
      actions: [
        { type: "TYPE_INTO", target: "email", text: "kaushalkumaryadav@gmail.com", clear: true },
        { type: "CLICK_TARGET", target: "male" },
        { type: "TYPE_INTO", target: "mobile", text: "95523625", clear: true },
      ],
    });
    expect(planOfflineCommand("check last time Yadav")).toEqual({
      ok: true,
      actions: [{ type: "TYPE_INTO", target: "last name", text: "Yadav", clear: true }],
    });
    expect(planOfflineCommand("fill the form")).toEqual({
      ok: true,
      actions: [],
      readInfo: true,
    });
    expect(planOfflineCommand("registration number 12300 505")).toEqual({
      ok: true,
      actions: [{ type: "TYPE_INTO", target: "registration", text: "12300505", clear: true }],
    });
    expect(planOfflineCommand("open whatsapp")).toEqual({
      ok: true,
      actions: [{ type: "NAVIGATE", url: "https://web.whatsapp.com" }],
    });
    expect(planOfflineCommand("suman ko msg kro hii")).toEqual({
      ok: true,
      actions: [
        { type: "TYPE_INTO", target: "search", text: "suman", clear: true },
        { type: "CLICK_TARGET", target: "suman" },
        { type: "TYPE_INTO", target: "message", text: "hii" },
        { type: "PRESS", key: "Enter" },
      ],
    });
    expect(planOfflineCommand("please page up")).toEqual({
      ok: true,
      actions: [{ type: "SCROLL", dy: -500 }],
    });
    expect(planOfflineCommand("page ko Upar karo")).toEqual({
      ok: true,
      actions: [{ type: "SCROLL", dy: -500 }],
    });
    expect(planOfflineCommand("scroll karo page ko")).toEqual({
      ok: true,
      actions: [{ type: "SCROLL", dy: 500 }],
    });
    expect(planOfflineCommand("please remove subject name")).toEqual({
      ok: true,
      actions: [{ type: "TYPE_INTO", target: "subjects", text: "", clear: true }],
    });
    expect(planOfflineCommand("do select hobbies are sports and music")).toEqual({
      ok: true,
      actions: [
        { type: "CLICK_TARGET", target: "sports" },
        { type: "CLICK_TARGET", target: "music" },
      ],
    });
    expect(planOfflineCommand("please choose my profile as develops")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "develops" }],
    });
    expect(planOfflineCommand("so update my name is Kaushal Kumar Yadav")).toEqual({
      ok: true,
      actions: [
        { type: "TYPE_INTO", target: "first name", text: "Kaushal", clear: true },
        { type: "TYPE_INTO", target: "last name", text: "Kumar Yadav", clear: true },
      ],
    });
    expect(planOfflineCommand("okay now now registration number is 12300505")).toEqual({
      ok: true,
      actions: [{ type: "TYPE_INTO", target: "registration", text: "12300505", clear: true }],
    });
    expect(planOfflineCommand("and mobile mobile number is 955 23625")).toEqual({
      ok: true,
      actions: [{ type: "TYPE_INTO", target: "mobile", text: "95523625", clear: true }],
    });
    expect(planOfflineCommand("remove what you have typed")).toEqual({
      ok: true,
      actions: [{ type: "TYPE_INTO", target: "__LAST_FIELD__", text: "", clear: true }],
    });
    expect(planOfflineCommand("type this message mujhe nahin Pata Tha sorry")).toEqual({
      ok: true,
      actions: [{ type: "TYPE", text: "mujhe nahin Pata Tha sorry" }],
    });
    expect(planOfflineCommand("laughing emoji")).toEqual({
      ok: true,
      actions: [{ type: "TYPE", text: " 😂" }],
    });
    expect(planOfflineCommand("click on emoji which is laughing")).toEqual({
      ok: true,
      actions: [{ type: "TYPE", text: " 😂" }],
    });
    expect(planOfflineCommand("and also include a smiley emoji")).toEqual({
      ok: true,
      actions: [{ type: "TYPE", text: " 😊" }],
    });
    expect(planOfflineCommand("search youtube")).toEqual({
      ok: true,
      actions: [{ type: "NAVIGATE", url: "https://www.youtube.com" }],
    });
    expect(planOfflineCommand("search python tutorials on youtube")).toEqual({
      ok: true,
      actions: [{ type: "NAVIGATE", url: "https://www.youtube.com/results?search_query=python%20tutorials" }],
    });
    expect(planOfflineCommand("click on emoji")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "emoji" }],
    });
    expect(planOfflineCommand("open emoji")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "emoji" }],
    });
    expect(planOfflineCommand("send")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "send" }],
    });
    expect(planOfflineCommand("open the 4th tab")).toEqual({
      ok: true,
      actions: [{ type: "TAB_SWITCH", index: 4 }],
    });
    expect(planOfflineCommand("open the fifth tab")).toEqual({
      ok: true,
      actions: [{ type: "TAB_SWITCH", index: 5 }],
    });
    expect(planOfflineCommand("open the chrome 5th tab")).toEqual({
      ok: true,
      actions: [{ type: "TAB_SWITCH", index: 5 }],
    });
    expect(planOfflineCommand("search a contact")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "Search or start a new chat" }],
    });
    expect(planOfflineCommand("search contact Suman")).toEqual({
      ok: true,
      actions: [{ type: "TYPE_INTO", target: "Search or start a new chat", text: "Suman", clear: true }],
    });
    expect(planOfflineCommand("send hello message")).toEqual({
      ok: true,
      actions: [
        { type: "TYPE", text: "hello" },
        { type: "CLICK_TARGET", target: "send" },
      ],
    });
    expect(planOfflineCommand("send mujhe nahin pata")).toEqual({
      ok: true,
      actions: [
        { type: "TYPE", text: "mujhe nahin pata" },
        { type: "CLICK_TARGET", target: "send" },
      ],
    });
    expect(planOfflineCommand("सेंड हेलो मैसेज")).toEqual({
      ok: true,
      actions: [
        { type: "TYPE", text: "हेलो" },
        { type: "CLICK_TARGET", target: "send" },
      ],
    });
    expect(planOfflineCommand("type jo bhi Samajh Mein Aaya Karo")).toEqual({
      ok: true,
      actions: [{ type: "TYPE", text: "jo bhi Samajh Mein Aaya Karo" }],
    });
    expect(planOfflineCommand("type message jo bhi Samajh Mein Aaye karo")).toEqual({
      ok: true,
      actions: [{ type: "TYPE", text: "jo bhi Samajh Mein Aaye karo" }],
    });
    expect(planOfflineCommand("likho mujhe nahi pata")).toEqual({
      ok: true,
      actions: [{ type: "TYPE", text: "mujhe nahi pata" }],
    });
    expect(planOfflineCommand("kaise ho likho")).toEqual({
      ok: true,
      actions: [{ type: "TYPE", text: "kaise ho" }],
    });
    expect(planOfflineCommand("लिखो कैसे हो")).toEqual({
      ok: true,
      actions: [{ type: "TYPE", text: "कैसे हो" }],
    });
    expect(planOfflineCommand("press escape")).toEqual({
      ok: true,
      actions: [{ type: "PRESS", key: "Escape" }],
    });
    expect(planOfflineCommand("click on second song")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "__NTH_RESULT__:2" }],
    });
    expect(planOfflineCommand("play second song")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "__NTH_RESULT__:2" }],
    });
    expect(planOfflineCommand("play case teri rani ladegi song")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "case teri rani ladegi" }],
    });
    expect(planOfflineCommand("search Khesari Lal Yadav new song")).toEqual({
      ok: true,
      actions: [
        { type: "TYPE_INTO", target: "search", text: "Khesari Lal Yadav new song", clear: true },
        { type: "PRESS", key: "Enter" },
      ],
    });
  });

  it("validates URLs and rejects dangerous schemes", () => {
    expect(validateSafeUrl("youtube")).toEqual({ ok: true, url: "https://www.youtube.com" });
    expect(validateSafeUrl("github.com")).toEqual({ ok: true, url: "https://github.com/" });
    expect(validateSafeUrl("javascript:alert(1)").ok).toBe(false);
    expect(validateSafeUrl("data:text/html,<h1>x</h1>").ok).toBe(false);
    expect(validateSafeUrl("file:///C:/Windows/System32").ok).toBe(false);

    expect(planOfflineCommand("open javascript:alert(1)").ok).toBe(false);
    expect(isSafeHttpUrl("https://example.com")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
  });

  it("rejects ambiguous, question-style, and unsupported commands safely", () => {
    expect(planOfflineCommand("asdf qwer").ok).toBe(false);
    expect(planOfflineCommand("Who is the president?").ok).toBe(false);
    expect(planOfflineCommand("").ok).toBe(false);
    expect(Object.keys(COMMAND_REGISTRY).length).toBeGreaterThanOrEqual(12);
  });

  it("flags consequential actions for human confirmation", () => {
    const loginPlan = planOfflineCommand("Click login");
    expect(loginPlan.ok).toBe(true);
    if (loginPlan.ok) {
      expect(loginPlan.requiresConfirmation).toBe(true);
      expect(loginPlan.approvalReasons?.length).toBeGreaterThan(0);
    }

    const enterPlan = planOfflineCommand("Press Enter");
    expect(enterPlan.ok).toBe(true);
    if (enterPlan.ok) {
      expect(enterPlan.requiresConfirmation).toBe(true);
    }
  });
});

describe("Stage 1: Background Browser-Level Actions", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("executes NAVIGATE, TAB_NEW, TAB_CLOSE, HISTORY_BACK, and HISTORY_FORWARD via chrome.tabs", async () => {
    const tabsMock = {
      query: vi.fn(async () => [{ id: 42, url: "https://demoqa.com/" }]),
      update: vi.fn(async () => ({})),
      create: vi.fn(async () => ({ id: 43 })),
      remove: vi.fn(async () => {}),
      goBack: vi.fn(async () => {}),
      goForward: vi.fn(async () => {}),
    };
    vi.stubGlobal("chrome", { tabs: tabsMock });

    expect(await executeBrowserLevelAction({ type: "NAVIGATE", url: "https://www.youtube.com" })).toEqual({
      ok: true,
      detail: "Navigated to https://www.youtube.com",
    });
    expect(tabsMock.update).toHaveBeenCalledWith(42, { url: "https://www.youtube.com" });

    expect(await executeBrowserLevelAction({ type: "TAB_NEW" })).toEqual({
      ok: true,
      detail: "Opened new tab",
    });
    expect(tabsMock.create).toHaveBeenCalledWith({});

    expect(await executeBrowserLevelAction({ type: "TAB_CLOSE" })).toEqual({
      ok: true,
      detail: "Closed active tab",
    });
    expect(tabsMock.remove).toHaveBeenCalledWith(42);

    expect(await executeBrowserLevelAction({ type: "HISTORY_BACK" })).toEqual({
      ok: true,
      detail: "Navigated back in tab history",
    });
    expect(tabsMock.goBack).toHaveBeenCalledWith(42);

    expect(await executeBrowserLevelAction({ type: "HISTORY_FORWARD" })).toEqual({
      ok: true,
      detail: "Navigated forward in tab history",
    });
    expect(tabsMock.goForward).toHaveBeenCalledWith(42);
  });

  it("blocks unsafe URLs and restricted browser pages", async () => {
    const tabsMock = {
      query: vi.fn(async () => [{ id: 99, url: "chrome://extensions/" }]),
      update: vi.fn(),
      create: vi.fn(),
      remove: vi.fn(),
      goBack: vi.fn(),
      goForward: vi.fn(),
    };
    vi.stubGlobal("chrome", { tabs: tabsMock });

    const unsafeNav = await executeBrowserLevelAction({ type: "NAVIGATE", url: "javascript:alert(1)" });
    expect(unsafeNav?.ok).toBe(false);
    expect(tabsMock.update).not.toHaveBeenCalled();

    const restrictedBack = await executeBrowserLevelAction({ type: "HISTORY_BACK" });
    expect(restrictedBack?.ok).toBe(false);
    expect(restrictedBack?.detail).toMatch(/restricted page/i);
    expect(tabsMock.goBack).not.toHaveBeenCalled();
  });
});
