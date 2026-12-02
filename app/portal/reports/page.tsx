import Link from "next/link";
import { redirect } from "next/navigation";

import { isAuthenticated } from "@/lib/auth";
import { readConfig } from "@/lib/config-store";
import { formatPriceLabel } from "@/lib/funnel";
import {
  buildProfitTimeline,
  getAdSpendEntries,
  getReportOrders,
  getShopifyConnectionState,
  getShopifyInventorySnapshot,
  summarizeProductSales,
  summarizeWeeklyProfitLoss,
  totalProfitLoss,
} from "@/lib/reports";
import { ProfitTimelineChart } from "./profit-timeline-chart";

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  if (!(await isAuthenticated())) {
    redirect("/portal");
  }

  const config = await readConfig();
  const shopifyState = await getShopifyConnectionState(config);
  const allOrders = await getReportOrders(config);
  const requestedMonth = (await searchParams).month || "";
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth) ? requestedMonth : "";
  const snapshots = getAdSpendEntries(config).map((entry) => ({ time: Date.parse(entry.recordedAt), amount: Number(entry.totalAmount.replace(/[^0-9.-]/g, "")) || 0 })).filter((entry) => Number.isFinite(entry.time)).sort((a, b) => a.time - b.time);
  const spendAt = (time: number) => {
    const nextIndex = snapshots.findIndex((entry) => entry.time >= time);
    if (nextIndex < 0) return snapshots.at(-1)?.amount || 0;
    const next = snapshots[nextIndex];
    const previous = snapshots[nextIndex - 1];
    if (!previous) return next.time === time ? next.amount : 0;
    const fraction = (time - previous.time) / (next.time - previous.time);
    return previous.amount + (next.amount - previous.amount) * fraction;
  };
  const start = month ? Date.parse(`${month}-01T00:00:00Z`) : 0;
  const end = month ? Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1) : 0;
  const monthlySpend = month ? Math.max(0, spendAt(end) - spendAt(start)) : 0;
  const selectedOrders = month ? allOrders.filter((order) => {
    const time = Date.parse(order.purchasedAtTimestamp || `${order.purchasedAt}T12:00:00Z`);
    return time >= start && time < end;
  }) : allOrders;
  const orders = month ? selectedOrders.map((order) => {
    const adSpendAllocated = monthlySpend / (selectedOrders.length || 1);
    return { ...order, adSpendAllocated, profitLoss: order.revenue - order.unitCostTotal - order.postageCost - adSpendAllocated };
  }) : allOrders;
  let inventorySnapshot: Record<string, number | null> = {};
  try {
    inventorySnapshot = await getShopifyInventorySnapshot(config);
  } catch (error) {
    console.error("Shopify inventory snapshot failed for reports.", error);
  }
  const adSpendEntries = [...getAdSpendEntries(config)].filter((entry) => !month || (Date.parse(entry.recordedAt) >= start && Date.parse(entry.recordedAt) < end)).sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
  let revenue = 0, costs = 0, spend = 0;
  const profitTimeline = month ? [...orders].sort((a, b) => (a.purchasedAtTimestamp || a.purchasedAt).localeCompare(b.purchasedAtTimestamp || b.purchasedAt)).map((order) => {
    revenue += order.revenue;
    costs += order.unitCostTotal + order.postageCost;
    spend += order.adSpendAllocated;
    return { timestamp: order.purchasedAtTimestamp || `${order.purchasedAt}T12:00:00Z`, label: order.orderNumber, netProfit: revenue - costs - spend, cumulativeGrossProfit: revenue - costs, cumulativeAdSpend: spend, cumulativeCosts: costs, cumulativeRevenue: revenue, kind: "order" as const };
  }) : buildProfitTimeline(config, orders);
  const productSales = summarizeProductSales(orders, config, inventorySnapshot);
  const weeklyProfitLoss = summarizeWeeklyProfitLoss(orders);
  const totalPnL = month && orders.length === 0 ? -monthlySpend : totalProfitLoss(orders);
  const isLive = shopifyState.status === "connected" && orders.some((order) => order.source === "shopify");
  const hasLiveConnection = shopifyState.status === "connected";

  return (
    <main className="section hero portal-surface">
      <div className="shell stack">
        <header className="site-header">
          <div>
            <span className="eyebrow">Reports</span>
            <h1 className="section-heading">Funnel Reporting</h1>
            <p className="microcopy">
              {isLive
                ? "Live Shopify funnel orders are being pulled into this report using your configured tracking rule. For privacy, customer data is no longer cached in the repo-backed config store."
                : hasLiveConnection
                  ? "Shopify is connected. If the tables are still sparse, that usually means there are no matching orders yet for the tracked SKU or discount code, or that older history needs a fresh live pull."
                : "This page can fall back to placeholder rows until Shopify reporting is fully connected."}
            </p>
          </div>
          <div className="portal-header-actions">
            <a href="/portal/reports/export" className="button">
              Export all orders CSV
            </a>
            <Link href="/portal/dashboard" className="button secondary">
              Back to portal
            </Link>
          </div>
        </header>

        <form className="admin-card" action="/portal/reports">
          <label htmlFor="report-month">Filter by month </label>
          <input id="report-month" type="month" name="month" defaultValue={month} />{" "}
          <button className="button" type="submit">Show report</button>{" "}
          <Link href="/portal/reports">All time</Link>
          {month ? <p className="microcopy">Monthly ad spend is estimated from cumulative snapshots and divided equally across this month&apos;s orders. Times use UTC.</p> : null}
        </form>

        <section className="reports-grid">
          <article className="admin-card stack">
            <h2>Summary</h2>
            <div className="reports-summary-cards">
              <div className="summary-card">
                <strong>Total Profit/Loss</strong>
                <div className="reports-metric">{formatPriceLabel(totalPnL)}</div>
              </div>
              <div className="summary-card">
                <strong>{config.reporting?.trackedProductSku ? "Tracked SKU" : "Tracked discount code"}</strong>
                <div className="reports-metric-code">
                  {config.reporting?.trackedProductSku || config.reporting?.reportDiscountCode || "FREECD"}
                </div>
              </div>
              <div className="summary-card">
                <strong>{month ? "Estimated monthly ad spend" : "Total ad spend"}</strong>
                <div className="reports-metric">
                  {formatPriceLabel(month ? monthlySpend : Number(config.reporting?.totalAdSpend?.replace(/[^0-9.]/g, "") || 0))}
                </div>
              </div>
            </div>
          </article>

          <article className="admin-card stack">
            <h2>Products sold</h2>
            <div className="reports-list reports-product-sales">
              {productSales.length > 0 ? (
                productSales.map((item) => (
                  <div key={item.productName} className="reports-product-sales-row">
                    <div className="reports-product-sales-header">
                      <span className="portal-list-item-stack">
                        <strong>{item.productName}</strong>
                        <span className="microcopy">
                          Current stock: {formatStockLabel(item.availableStock)}
                        </span>
                      </span>
                      <strong>{item.quantity} sold</strong>
                    </div>
                    {item.variants.length > 0 ? (
                      <div className="reports-product-variant-list">
                        {item.variants.map((variant) => (
                          <div key={`${item.productName}-${variant.name}`} className="reports-product-variant-row">
                            <strong>{variant.name}</strong>
                            <span>
                              {variant.quantity} sold · {formatStockLabel(variant.availableStock)}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))
              ) : (
                <p className="microcopy">No orders yet.</p>
              )}
            </div>
          </article>
        </section>

        <section className="reports-grid">
          <article className="admin-card stack">
            <h2>Profit over time</h2>
            {profitTimeline.length > 1 ? (
              <ProfitTimelineChart points={profitTimeline} />
            ) : (
              <p className="microcopy">Add orders and ad spend snapshots to build the graph.</p>
            )}
          </article>

          <article className="admin-card stack">
            <h2>Ad spend log</h2>
            <div className="reports-list reports-list-scroll">
              {adSpendEntries.length > 0 ? (
                adSpendEntries.map((entry) => (
                  <div key={entry.id} className="reports-list-row">
                    <span className="portal-list-item-stack">
                      <strong>{formatPortalDateTime(entry.recordedAt)}</strong>
                      <span className="microcopy">{entry.notes || "No note"}</span>
                    </span>
                    <strong>{entry.totalAmount}</strong>
                  </div>
                ))
              ) : (
                <p className="microcopy">No ad spend snapshots yet.</p>
              )}
            </div>
          </article>
        </section>

        <section className="reports-grid">
          <article className="admin-card stack">
            <h2>Weekly Profit/Loss</h2>
            <div className="reports-list">
              {weeklyProfitLoss.length > 0 ? (
                weeklyProfitLoss.map((item) => (
                  <div key={item.weekStart} className="reports-list-row">
                    <span>{item.weekStart}</span>
                    <strong>{formatPriceLabel(item.profitLoss)}</strong>
                  </div>
                ))
              ) : (
                <p className="microcopy">Tracked July 2026 orders will appear here once Shopify pulls them in.</p>
              )}
            </div>
          </article>

          <article className="admin-card stack">
            <h2>Shopify connection status</h2>
            <div
              className={`reports-status-box ${
                shopifyState.status === "connected"
                  ? "is-success"
                  : shopifyState.status === "error"
                    ? "is-error"
                    : "is-waiting"
              }`}
            >
              <strong>
                {shopifyState.status === "connected"
                  ? "Shopify connected"
                  : shopifyState.status === "error"
                    ? "Shopify configured, but the API call failed"
                    : "Waiting for Shopify Admin API credentials"}
              </strong>
              <p className="microcopy">
                {shopifyState.message}
              </p>
            </div>
          </article>
        </section>

        <section className="admin-card stack">
          <h2>Order list</h2>
          <div className="reports-table-wrap reports-table-scroll">
            <table className="reports-table">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Date</th>
                  <th>Items</th>
                  <th>Available</th>
                  <th>Revenue</th>
                  <th>Unit cost</th>
                  <th>Postage</th>
                  <th>Allocated ad spend</th>
                  <th>Profit/Loss</th>
                </tr>
              </thead>
              <tbody>
                {orders.length > 0 ? (
                  orders.map((order) => (
                    <tr key={order.id}>
                      <td>{order.orderNumber}</td>
                      <td>{order.purchasedAt}</td>
                      <td>
                        <div className="reports-item-stack">
                          {order.items.map((item) => (
                            <div key={`${order.id}-${item.productName}`} className="reports-item-line">
                              <span>{item.productName}</span>
                              <span>x{item.quantity}</span>
                            </div>
                          ))}
                        </div>
                      </td>
                      <td>
                        <div className="reports-item-stack">
                          {order.items.map((item) => (
                            <div key={`${order.id}-${item.productName}-stock`} className="reports-item-line">
                              <span>{item.productName}</span>
                              <span>{item.availableStock ?? "—"}</span>
                            </div>
                          ))}
                        </div>
                      </td>
                      <td>{formatPriceLabel(order.revenue)}</td>
                      <td>{formatPriceLabel(order.unitCostTotal)}</td>
                      <td>{formatPriceLabel(order.postageCost)}</td>
                      <td>{formatPriceLabel(order.adSpendAllocated)}</td>
                      <td>{formatPriceLabel(order.profitLoss)}</td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={9} className="reports-empty">
                      No qualifying orders yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  );
}

function formatStockLabel(stock: number | null) {
  if (stock == null) return "Stock unavailable";
  if (stock <= 0) return "Out of stock";
  return `${stock} available`;
}

function formatPortalDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Europe/London",
  }).format(date);
}
