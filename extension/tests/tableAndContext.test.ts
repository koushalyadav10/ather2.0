import { describe, expect, it } from "vitest";
import { discoverPageCapabilities, extractStructuredTables, invalidateDiscoveryCache } from "../src/content/webDiscovery";
import { observeBrowserScreen } from "../src/content/screenObserver";
import { buildSanitizedAiContext } from "../src/sidepanel/aiContext";
import type { PreviewResult } from "../src/shared/types";

describe("Task 2: Structured Table Extraction (HTML, ARIA, Malformed, Dynamic, Pagination & PII)", () => {
  it("extracts native HTML table with headers, empty cells, uneven rows, pagination & PII redaction", () => {
    document.body.innerHTML = `
      <section>
        <table id="emp-table">
          <caption>Employee Directory</caption>
          <thead>
            <tr><th>Name</th><th>Email</th><th>Role</th></tr>
          </thead>
          <tbody>
            <tr><td>Koushal</td><td>koushal@example.com</td><td>Engineer</td></tr>
            <tr><td>Amit</td><td></td></tr>
            <tr><td>Suman</td><td>suman@test.org</td><td>Lead</td><td>ExtraCell</td></tr>
          </tbody>
        </table>
        <nav aria-label="Table pagination">
          <button aria-label="Previous page">Prev</button>
          <button aria-label="Next page">Next</button>
        </nav>
      </section>
    `;

    const tables = extractStructuredTables(document);
    expect(tables).toHaveLength(1);
    const t = tables[0];
    expect(t.kind).toBe("html");
    expect(t.caption).toBe("Employee Directory");
    expect(t.headers).toEqual(["Name", "Email", "Role", "Column 4"]);
    expect(t.totalRowCount).toBe(3);
    expect(t.rawRows[0]).toEqual(["Koushal", "[EMAIL]", "Engineer", ""]);
    expect(t.rawRows[1]).toEqual(["Amit", "", "", ""]);
    expect(t.rawRows[2]).toEqual(["Suman", "[EMAIL]", "Lead", "ExtraCell"]);
    expect(t.rows[0]["Email"]).toBe("[EMAIL]");
    expect(t.hasPagination).toBe(true);
    expect(t.paginationControls).toContain("Previous page");
    expect(t.paginationControls).toContain("Next page");
  });

  it("extracts ARIA [role=table] and updates on dynamic row insertion", () => {
    invalidateDiscoveryCache();
    document.body.innerHTML = `
      <div role="table" aria-label="Metrics Grid">
        <div role="row">
          <div role="columnheader">Metric</div>
          <div role="columnheader">Value</div>
        </div>
        <div role="row">
          <div role="cell">Latency</div>
          <div role="cell">12ms</div>
        </div>
      </div>
    `;

    const first = discoverPageCapabilities(true);
    expect(first.tables).toHaveLength(1);
    expect(first.tables[0].kind).toBe("aria");
    expect(first.tables[0].rows).toEqual([{ Metric: "Latency", Value: "12ms" }]);

    // Dynamically append a new row
    const grid = document.querySelector('[role="table"]')!;
    const newRow = document.createElement("div");
    newRow.setAttribute("role", "row");
    newRow.innerHTML = `<div role="cell">Memory</div><div role="cell">85MB</div>`;
    grid.appendChild(newRow);
    invalidateDiscoveryCache();

    const updated = discoverPageCapabilities(false);
    expect(updated.tables[0].totalRowCount).toBe(2);
    expect(updated.tables[0].rows[1]).toEqual({ Metric: "Memory", Value: "85MB" });
  });

  it("enforces large table row limits and sets truncated flag", () => {
    const rowsHtml = Array.from({ length: 30 }, (_, i) => `<tr><td>Item ${i}</td><td>${i}</td></tr>`).join("");
    document.body.innerHTML = `<table><thead><tr><th>Item</th><th>Qty</th></tr></thead><tbody>${rowsHtml}</tbody></table>`;

    const tables = extractStructuredTables(document);
    expect(tables[0].totalRowCount).toBe(30);
    expect(tables[0].rawRows).toHaveLength(25);
    expect(tables[0].truncated).toBe(true);
  });
});

describe("Task 3: Capability & Table-Aware Sanitized Context", () => {
  it("includes redacted table summaries inside buildSanitizedAiContext", () => {
    document.body.innerHTML = `<table><thead><tr><th>Order</th><th>Total</th></tr></thead><tbody><tr><td>#1</td><td>500</td></tr></tbody></table>`;
    const capMap = discoverPageCapabilities(true);
    const preview: PreviewResult = {
      ok: true,
      detail: "ok",
      imageDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      snapshot: {
        page: { origin: "https://example.com", path: "/orders", title: "Orders" },
        viewport: { w: 1280, h: 800, dpr: 1 },
        stats: { nodes: 1, redactedSpans: 0, maskedRegions: 0, byType: {}, nodesTruncated: false, complete: true },
        maskRects: [],
        nodes: [],
      },
    };
    const ctx = buildSanitizedAiContext(preview, capMap);
    expect(ctx.tables).toEqual([{ caption: "Table 1", headers: ["Order", "Total"], rowCount: 1, hasPagination: false }]);
  });
});

describe("Task 4: WhatsApp Visible Conversation Context with PII Filtering", () => {
  it("extracts recent visible messages with sender role and redacts PII", () => {
    // Mock location origin to web.whatsapp.com
    Object.defineProperty(window, "location", {
      value: { origin: "https://web.whatsapp.com", pathname: "/" },
      configurable: true,
    });
    document.body.innerHTML = `
      <div id="main">
        <header><span title="Suman">Suman</span></header>
        <div class="message-in" data-pre-plain-text="[10:00 AM] Suman: ">
          <span class="selectable-text">Mera email suman@example.com hai</span>
        </div>
        <div class="message-out">
          <span class="selectable-text">Okay noted!</span>
        </div>
        <footer>
          <div role="textbox" contenteditable="true" aria-label="Type a message"></div>
        </footer>
      </div>
    `;
    const obs = observeBrowserScreen();
    expect(obs.page.app).toBe("whatsapp");
    expect(obs.activeChat?.headerTitle).toBe("Suman");
    expect(obs.activeChat?.recentMessages).toEqual([
      { sender: "incoming", author: "Suman", text: "Mera email [EMAIL] hai" },
      { sender: "outgoing", author: "You", text: "Okay noted!" },
    ]);
  });
});
