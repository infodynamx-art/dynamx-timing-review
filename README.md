[![Dynamx Timing Review. See when customers come back. The dial shows a fictional store.](./media/timing-review.png)](https://infodynamx-art.github.io/dynamx-timing-review/)

**When do your customers come back?** Dynamx Timing Review is a free tool that reads a Shopify orders export in your browser and shows how long customers take to order again. It turns that into flow delays, Klaviyo segment rules and a first test.

**[Watch the 43-second demo](https://infodynamx-art.github.io/dynamx-timing-review/media/demo.mp4)** &nbsp; · &nbsp; [Open the example](https://infodynamx-art.github.io/dynamx-timing-review/#example) &nbsp; · &nbsp; [Use your own orders export](https://infodynamx-art.github.io/dynamx-timing-review/) &nbsp; · &nbsp; [How the product works](#how-the-product-works)

The demo and the example use a fictional store. Your own file is read on your device and is never uploaded.

## When would you send it?

**Example Botanicals** is a fictional shop. In just under two years, 58,442 customers placed a first order and 15,599 of them have ordered again. Those second orders do not arrive evenly.

| Marker | Day after the first order | Second orders in by then |
| --- | ---: | ---: |
| Nudge | 42 | 50% |
| Winback | 105 | 80% |
| Lapsed | 260 | 95% |

The shares are of the second orders that arrive within a year. The busiest week is day 21 to 27, and **20% of second orders arrive after day 105**. A post-purchase series that ends in week one sends nothing while most of those orders are being decided.

[![The example review. Half of second orders arrive by day 42, and 32% of customers reorder within a year.](./media/example-timing.png)](https://infodynamx-art.github.io/dynamx-timing-review/#example)

### Why a spreadsheet reads early

Averaging the gaps you can already see puts the 80% mark at **day 82**. That count leaves out every recent customer who has not had time to come back yet. Allowing for them moves it to **day 105**, about three weeks later. A winback offer timed by the first number goes out while more customers are still on their way back.

### The first test I’d run

About **943 first-time buyers** reach day 42 each week without a second order. **11.5%** of them reorder by day 105.

1. **Check the measurement.** Confirm the flow drops anyone who has reordered. In Klaviyo the flow filter is “Placed Order zero times since starting this flow”.
2. **Change one thing.** Send a random half of those buyers one email near day 42. Send the other half nothing new.
3. **Decide what counts.** Compare the share of each half with a second order by day 105. Seeing a lift from 11.5% to 13.2% takes about 5,825 customers in each half, which is about 13 weeks at this volume.

All figures in this example are fictional. Order history shows when customers came back. It can’t show what an email would have changed, which is why the test leaves half the buyers alone.

<details>
<summary><strong>See the curve, the segments and the month-by-month table</strong></summary>

![The curve for Example Botanicals with the nudge, winback and lapsed markers, and sliders to move them.](./media/example-curve.png)

Move a marker and every section updates. Type in the delays your flows use today to see how much of the window they miss.

![Customers by zone for one-time and repeat buyers, each with Klaviyo segment rules ready to copy.](./media/example-zones.png)

Each zone comes with the segment rules to build it in Klaviyo and an estimate of how many of those customers would still come back on current habits.

![Reorder rate for each month of new customers at 30, 60, 90, 180 and 365 days.](./media/example-months.png)

Customers who joined in November and December reordered less often than a typical month. A cell stays empty until every customer from that month has had the full window.

</details>

## How the product works

**Export your orders.** In your Shopify admin, open Orders and choose Export. Exports from other platforms work when they have an order date and a customer email or ID. The page asks which column is which.

**Choose the file.** The review appears in a few seconds. Cancelled, refunded and zero-value orders are left out. Subscribers are set aside, because a renewal arrives on a schedule and says nothing about when a customer chooses to return.

**Take it into Klaviyo.** Copy the flow delays and the segment rules, download the customers in each zone, and print the review or save it as a PDF.

## Why it runs in your browser

An orders export holds customer emails and addresses. That is a lot to hand over for a free tool, so the page does the work on your device. There is no upload step and nothing at the other end to receive a file. After the page loads it makes no network requests. Turn off your connection, choose your file, and it still works.

It pairs with the [Dynamx Retention Review](https://github.com/infodynamx-art/dynamx-retention-review). The audit compares the emails you send. This review shows when a customer is ready for the next one.

<details>
<summary><strong>What we tested before sharing it</strong></summary>

- Checked the maths against a second calculation. For the example store, an independent Python calculation gives the same curve to nine decimal places, and the same marker days, zones, monthly table and product figures.
- Applied the Klaviyo segment rules to the example store’s order history. No customer landed in two segments, and each segment matched its zone to within the boundary day.
- Read a 21 MB Shopify-style export with 121,798 rows in Chrome. It gave the same review as the built-in example.
- Tried files the page can’t use as they are: a spreadsheet saved as .xlsx, an empty file, an export with no date column and a store with too little history. Each one gets a plain explanation, or a question about which column is which.
- Ran a store too small to finish a split test. The review says so and suggests a simpler check.
- Opened it at phone and desktop widths, and straight from disk with no web server.

</details>

## Run it yourself

You are welcome to run a copy on your own device, to check it or to use it on your own orders. There is no build step and nothing to install. Serve the folder and open it, or open `index.html` straight from disk.

```
python3 -m http.server 8080
```

`npm test` runs the checks. The engine tests need Node 18 or later. The browser tests also need Playwright and Chrome, and skip themselves when Playwright is missing. `PLAYWRIGHT_MODULE` can point at an existing Playwright module and `CHROME_PATH` at an installed Chrome.

| Path | What it holds |
| --- | --- |
| `index.html`, `styles.css` | The page |
| `js/engine.js` | Reads the CSV and does every calculation. Runs in Node too, which is how it is tested |
| `js/charts.js`, `js/app.js` | The dial, the charts and the page’s behavior |
| `js/backend.js` | Runs the engine off the main thread so the page stays responsive |
| `js/sample.js` | Invents the fictional example store |
| `tests/` | Engine and browser tests, plus the independent Python calculation they are compared with |
| `tools/` | Refreshes the example figures on the home screen and makes the images on this page |

## License

Using the tool is free, including for your own store. The code is public so you can see how it works and check what it does with your file. It is not open source: copying, changing or republishing it needs permission. The terms are in [LICENSE](./LICENSE).

---

A [Dynamx](https://dynamx.mx/) project by [Stephen O’Prey](https://github.com/infodynamx-art). © 2026, all rights reserved. The example store, its customers and its orders are invented.
