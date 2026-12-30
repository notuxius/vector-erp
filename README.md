# Vector ERP / Вектор ERP

Open your avatar → **Help → Workspace guide (PDF)** on desktop or mobile. The guide opens in a separate tab in the current Desk language. See the [guide update and review instructions](docs/workspace-guide/README.md) when changing the interface.

## Stock is the default workspace

Each ERP module opens with its main sections. Each record section shows up to three recently updated records you can read. Click its heading to open the full list, a record to view or edit it, or **+** to create a record if permitted. In **Appearance → Edit page layout**, drag sections by their handles or use Alt + arrow keys. Pin or unpin sections and choose **Save layout**. The order and visibility are personal to this account and browser.

[Склад / Stock](http://localhost:8080/desk/stock) brings **Receipts**, **Transfers**, **Dispatch** and **Stock Balance** together. The Dispatch section shows delivery notes. The **Dispatch** button opens the daily packing queue. **Receive goods** and **Transfer stock** start new documents. In **Manufacturing → Issue requests**, production staff can request parts against a submitted work order or choose **Without a work order** and specify the purpose, source and destination warehouses, parts and quantities. **Send to warehouse** submits either request to the same queue. The register shows requested, issued and outstanding amounts even after fulfilment. In **Stock → Issue to production**, stockkeepers can search by purpose and issue some or all outstanding parts. Confirming creates a linked stock entry to the requested destination. Ordinary warehouse transfers stay out of this queue. The queue removes completed lines. Production output is recorded separately. Search the balance table by item code or name and choose a warehouse to see on-hand, reserved and free quantities. Click the item name to open its form. **More** keeps counts, packing, returns, serials, settings and other permitted tools together. **More → Reports and charts** opens the original editable Stock workspace.

Use **user menu → My Settings → Modules** to enable or disable ERP workspaces. Keep at least one workspace selected. **Save** reloads Desk. Your choices follow your account across browsers. For a warehouse-only workspace, leave **Stock** on and turn off the rest. Use **Show Overview** above the list to open the Dashboard at sign-in. The checkbox is available when at least one selected module supplies Dashboard data. Turning off the last such module clears the checkbox. The assistant launcher only displays an already available assistant.

These preferences filter the ERP navigation, workspace links, quick search and Dashboard. They leave document permissions, direct links to related records, existing data, saved layouts and background jobs intact. Frappe supplies the available sidebars. `warehouse_core.module_preferences` stores the selection in a per-user default and assigns cross-module tools to their owning workspace. Test with `bench --site frontend execute warehouse_core.verify_modules.run` and `node apps/warehouse_core/tests/check_modules_ui.cjs` on the laptop demo.

Open the module menu at the bottom of the left panel and choose **Edit Sidebar**. The editor opens on **Just for me**. The preview includes the links inside collapsed groups. Hidden entries stay available in the list so you can restore them. Workspace managers can switch to **For everyone** to edit the shared layout. Stock and Selling use native sidebar entries, so **Transfers** and the unfiltered **Stock Entry** list can be arranged independently.

## Selling opens on orders

[Продажі / Selling](http://localhost:8080/desk/selling) opens **Orders**, with the most recently updated orders first. Search by order number, customer name or customer ID and filter by status. Click the order number to open it. **New order** starts a draft if you have create permission. **Full list** opens the standard [Sales Order list](http://localhost:8080/desk/selling/sales-order) with its own filters and bulk actions.

The sidebar keeps Orders, Customers, Quotations, Delivery Notes and Invoices visible where permitted by your modules and access rights. **More → Reports and charts** opens the original editable workspace. If Selling is hidden, enable it in **My Settings → Modules**.

## Buying opens on replenishment

Submitted purchase requests notify other authorized buyers in Desk. The payment queue includes submitted deferred orders and orders with receipts or billing even if the buyer skipped the manual invoice handoff. A daily 09:00 site-time job reminds authorized accounting staff about payments due today or overdue. The order due date takes priority over the earliest unpaid linked invoice. These Desk notifications are separate from optional invoice handoff alerts.

On a submitted supplier payment, **Send payment confirmation** previews one private PDF, PNG or JPEG for the supplier's primary email address. The outgoing purchasing mailbox queues the reviewed file once. Check Email Queue for delivery. For incoming Nova Poshta parcels, add one row per waybill to the order. Each waybill has independent tracking and links to its submitted receipts. Enter the quantities in each parcel and mark **More goods expected under this waybill** only for a split parcel. Cancelling a receipt reopens its quantities. For orders with waybills, select one on every receipt, including receipts created from the standard form. You can receive the last units only on the last open waybill with the split-parcel checkbox cleared. If an older order has no remaining quantities but still has open waybills, review it in **Expected receipts** before correcting the documents. The scheduler checks up to 100 pending waybills every 30 minutes using the company's enabled Nova Poshta integration. A tracking update never posts a receipt.

[Закупівлі / Buying](http://localhost:8080/desk/buying) brings together replenishment, purchase orders, expected receipts and the accounting payment queue. Enable Buying in **My Settings → Modules**. The first tab depends on your permissions. Click the item name in Replenishment or the purchase order number on the other tabs to open the record. Use the checkbox to select an item. Open the item’s Purchasing tab to review stock minimums. The chart icon opens the standard workspace.

**Stock minimums** supports a pooled company total, a default per warehouse and individual overrides. With no warehouse selected, Buying compares total availability with the sum of applicable minimums. Replenish to an editable target (twice the minimum by default) after deducting commitments from stock and including outstanding deliveries. Filter suppliers by category, country or name. Creating a draft, sending a private supplier invoice to accounting and reporting a discrepancy leave both stock and the ledger unchanged. The order tracks payment, receipt and invoice posting separately. New purchases complete automatically after full payment, receipt and discrepancy resolution. Clear **Automatic status** to require warehouse confirmation. Paid receipts awaiting billing stay in the accounting queue.

**In preparation** links to overlapping drafts for the item and warehouse. **Compare suppliers** shows preferred and alternative vendors, their contacts, last price per stock unit and median days to first receipt. Select replenishment rows and use **Upload invoice** to review a private invoice and save a draft. Structured PDF and XLSX text is processed locally. Scans need manual entry. When Vectoria is enabled, sending invoice text to the AI provider requires explicit confirmation and uses the existing chat quota and spending guard. The payment queue flags possible duplicate files and supplier invoice numbers. **Record payment** and **Prepare supplier invoice** open native forms for review. Accounts User gains read access to purchase orders through a one-time permission rule. Existing role assignments are preserved.

**Add Supplier** saves a new supplier and primary contact. **Request for Quotation** starts a draft with the selected replenishment rows. Submitting queues separate emails with the requested items, without creating supplier logins. In a saved purchase order, **Invoice from email** lets a buyer review and attach a private PDF, PNG or JPEG from the purchasing inbox before sending it to accounting.

Configure a site-specific Email Account with outgoing mail and incoming IMAP restricted to a purchasing folder. Select it as **Buying Settings → Fixed Outgoing Email Account**. Assign the mailbox and the **Inbox User** role only to authorized buyers. The laptop uses the `Vector-ERP-Test` Gmail label. The approved remote rollout will use `office@mtech.com.ua` with its own credentials. Keep passwords and tokens out of source control. See the [Ukrainian purchasing guide](docs/basic-workflows.uk.md#закупівля).

**Buying → Payment queue → Invoice alerts** lets a System Manager configure one accountant per company and select email, Telegram, Viber and WhatsApp independently. Rules start disabled. Use the ERP sign-in origin, a private Telegram chat ID, a Viber bot subscriber ID and an approved WhatsApp template with one body variable for the order URL. Use only the fields for the selected channels. Store bot and API credentials in the password fields. See the [setup guide](docs/basic-workflows.uk.md#сповіщення-бухгалтеру).

**Send for payment** queues one alert per enabled channel with the order handoff. The scheduler checks pending alerts on its next cycle, normally within four minutes on the laptop. Recipients must still have permission to view the order and payment entries. The message links to the authenticated order. The invoice file, amounts and bank details stay in ERP. **Alert log** distinguishes provider acceptance from email queueing. Check **Email Queue** for mail delivery. A provider timeout leaves a failed alert for review to avoid automatically sending a second copy. The internal payment queue works independently of delivery.

Run `bench --site frontend execute warehouse_core.verify_purchasing.run`, `bench --site frontend execute warehouse_core.verify_purchase_mail.run` and `node apps/warehouse_core/tests/check_purchasing_ui.cjs` on the demo with Buying enabled. The release workflow discovers these checks. The email check renders PDFs, verifies queue recipients and processes sample MIME attachments in a rolled-back transaction. It does not contact a mail server.

The same transaction check covers all four alert channels with mock provider responses. `node apps/warehouse_core/tests/check_invoice_alerts_ui.cjs` follows both payment queue actions in Ukrainian, Russian and English without saving any routing information.

## Pinning menu actions

Open **⋯** on a document, list or report and select the pin beside an action. The action gets its own button next to **⋯**. Select the crossed-out pin to remove the button. The action stays in **⋯**. With the keyboard, use **→** on an action to focus its pin, **Enter** to toggle it and **←** to return to the action. Pins are saved in this browser for your account, separately for each document type, list view and report. Only available actions appear.

Report printing starts pinned. Unpin **Print** to remove the printer shortcut and keep printing through **⋯ → Print**. On documents with a Vector template, **Print** opens that template and **Print Format** lets you choose another. You can pin either action independently.

## Estimating assembly and dispatch dates

Choose **Estimate completion** on a saved [Work Order](http://localhost:8080/desk/work-order/CNC-WO-001) or [Sales Order](http://localhost:8080/desk/sales-order/DISPATCH-SO-001). Set remaining person-hours, crew size, daily hours per worker and the first available workday. The estimate checks stock, reservations, incoming supplies and linked production. Missing supply dates keep the finish date open until you enter an assumption. Estimates are temporary and leave orders, inventory and staff assignments unchanged.

See the [Ukrainian workflow and assumptions](docs/production-and-assemblies.uk.md). The demo checks are `warehouse_core.verify_completion_estimate.run` and `node apps/warehouse_core/tests/check_completion_estimate_ui.cjs`.

## Printing from Desk

Choose **⋯ → Print** or use the printer icon in the page header. Stock, Selling and record lists print the loaded rows in their current order, with hidden columns omitted. Use **Load More** before printing to include additional rows. Stock and Selling include the current search and filter values.

Saved sales orders, sales invoices and delivery notes open their Vector print formats in a new tab with **Print** and **Get PDF**. Choose **⋯ → Print Format** to select a different template. Other printable documents and reports open the standard preview. Other Desk pages use the browser print dialog without the navigation panels. The button respects print permissions and document status.

## Optional modules and services

The headset button **Contact support** at the bottom right of Desk opens a feedback form even when AI is paused or hidden. It includes the current section, time, screen size and connection status. Only feedback opened from inside Vectoria includes chat context. Choose **Suggestion** or **Error**, attach up to five files (4 MB each), then select **Send to support** to get a ticket number.

`/desk/support-tickets` is available in Administration directly below Knowledge Base and from report confirmation dialogs. Administrator alone receives ticket alerts and sees the support panel in the dashboard’s Needs attention section. It shows the six newest unresolved tickets, links to their details, and separate Open and In Progress counts that open filtered lists. Administrator sees all reports, sender details and internal analysis, and can set Open / In Progress / Resolved. Other Desk users can track their own reports and statuses on the support tickets page. Existing reports start Open; duplicate errors are scoped to each sender. Verify locally with `bench --site frontend execute warehouse_core.verify_feedback.run` and `node scripts/check_support_tickets.cjs`.

Cloudflare quota protection is active at a 95% usage threshold for the MTech bot and both Pages sites. Private Telegram alerts notify the owner at 90%, at the 95% cutoff, and on recovery. Email alerts are intentionally disabled pending sender setup; the planned recipient is notuxius@gmail.com. See [quota thresholds and operations](docs/cloudflare-quotas.uk.md).

Vector ERP is a local business management system powered by ERPNext, with a Ukrainian interface. It supports the planned migration of an existing MoySklad client. `warehouse_core` adds a Ukrainian operations workspace, role profiles, and migration reference fields while retaining ERPNext's native transaction logic.

The **MTech Telegram bot** runs on Cloudflare Workers + D1 at `https://mtech-telegram-bot.notuxius.workers.dev`, using Telegram webhooks and a durable notification queue. Its source is in `services/telegram_worker`; shared Ukrainian content remains in `services/telegram_bot/content.json`. Run `npm test` in the Worker directory for behavioral parity, transaction, concurrency, and webhook checks. The Python simulator remains available with `python -m services.telegram_bot simulate`. The former Docker poller is stopped; do not start it while the cloud webhook is active. See the [Ukrainian setup and operations guide](docs/telegram-bot.uk.md).

Vectoria is paused by default in Desk and in the Telegram Worker. The deployed
ERP keeps its existing Desk and Telegram integration and offers the read-only
Flow pilot to System Managers. Telegram continues to handle customer requests
and deliver spending alerts. See the [pilot and restoration steps](docs/telegram-ai-pilot.uk.md).
The owner's **Вектор ERP** menu provides separate buttons for direct stock,
product search, AI questions, and knowledge questions. Search/AI buttons accept
the next message without a command prefix; customer drafts remain separate.

The **Адміністрування / Administration** module contains administrative configuration and retains its existing `Setup` identity and routes. The user avatar menu offers **Платформа / Platform** for framework tools and **Мої налаштування / My Settings → Profile** for personal preferences. The return link from Platform to ERP remains in the user menu and navigation logo. **Усі застосунки** is absent from the sidebar header dropdown. The **Вектор ERP** application tile opens **Склад** by default. With Dashboard enabled it opens **Огляд** (`/desk/operations-overview`).

## Available now

- Shared Automation Settings for manufacturing planning, Commerce, customer messaging, and scoped agent tools. See the [automation implementation plan](docs/commerce-automation-plan.uk.md) and [Ukraine integrations roadmap](docs/ukraine-integrations-plan.uk.md).
- Products, services, units, groups, prices, customers, suppliers, contacts, and warehouses.
- Purchase order → receipt → supplier invoice → payment.
- Sales order → delivery → customer invoice → payment.
- Order readiness dashboard with due/overdue orders, stock shortage estimates, invoice payment status, assigned users, and order/delivery links.
- Read-only sales-order completion check separates shipment, invoice settlement, and return review. The form clarifies that native `Completed` means shipped and billed, not necessarily paid. Outstanding refund/credit balances are identified separately. No automatic business completion or new shipment restrictions are imposed.
- Warehouse transfers, returns, inventory counts, and stock reports.
- Sales, purchasing, warehouse, accounting, and operations-manager role profiles.
- Unique optional MoySklad reference IDs on 21 master/transaction document types.
- Serialized CNC machines, configuration notes, service visits/history, and native manufacturing workflows.
- Expected production report with work-order drilldown, separate physical stock/purchase expectations/reservations, and partial-output/process-loss handling.
- Serialized assembly installations with links between machines and assemblies, removal/reinstallation history, duplicate-installation protection and inherited access restrictions. [Ukrainian guide](docs/production-and-assemblies.uk.md).
- Daily dispatch list with partial-shipment quantities and warehouse permissions; domestic Nova Poshta waybill creation and on-demand tracking.
- Ukrainian payment-request/invoice and delivery-note print formats; an operation audit journal records the submitting/cancelling user.
- Vector print formats use Chrome for PDF generation, with the image's bundled Chromium headless shell. Migrations upgrade their legacy wkhtmltopdf setting while preserving customized templates and other explicitly selected renderers.
- Five replaceable example users and an explicit, repeatable real-staff roster import.
- A separate opt-in demo setup with sample products, stock, and draft orders.
- Optional CNC training production: four partially completed orders, a machine with serialized assemblies, completed spindle replacement history and a spare for practice. [Scenario and expected quantities](docs/production-demo.uk.md); seed with `scripts/erp.ps1 demo-production` after basic demo setup.

Select **Show Overview** in **My Settings → Modules** to open [Vector ERP → Dashboard](http://localhost:8080/desk/operations-overview). This optional homepage shows enabled sections of Sales, Accounting, Purchasing, and Stock with its own overview sidebar and no module prefix. Needs attention appears first in both the sidebar and page content, followed by Sales, Accounting, Purchasing, Stock, and Quick access. The chart period is selected from the toolbar button immediately after Appearance (3, 6, or 12 months). Sidebar links scroll to these sections and highlight the current section. The Needs attention badge totals all permitted overdue sales and purchase orders, independently of the six-row previews, and updates on refresh. Unavailable sections are omitted. The sidebar uses the standard collapse/expand control and mobile drawer; module pages retain their own navigation. It shows open and overdue sales/purchase orders, unpaid customer/supplier invoice counts, and draft delivery/stock documents, across all accessible companies, with record drilldowns. Counts and lists respect the signed-in user's permissions. Refresh on demand or return to the page for current data. The Stock workspace remains at [Склад](http://localhost:8080/desk/stock). See [the Ukrainian walkthrough](docs/basic-workflows.uk.md).

ERP page headers show the module and sidebar section before the existing page title (for example, **Склад → Ще → Готовність замовлень до відправлення**). The path follows the user's available navigation; module destinations are clickable when configured. Overflowing labels use an ellipsis, with their full text available in styled tooltips on hover or keyboard focus and to assistive technology. Row and breadcrumb tooltips appear only while their text is clipped; fitting labels stay quiet, including after resizing.

The location path and page title stay on one line at every width, preventing breadcrumb wrapping from moving the title and controls vertically during resizing. Header actions move together to a separate row when the title and controls need more space, including after sidebar resizing or switching between compact and full-width layouts. Search and notifications share the page action row when outside the top module bar; their text labels appear when space permits and collapse to accessible icons when needed. Long titles use the available width on phones. Run `node scripts/check_header_layout.cjs` with Playwright available to check header resizing across lists, forms, workspaces, and reports.

Compact content centers at up to 1024px by default. Desktop lists with seven or more visible columns use the available width beside the sidebar. Filters expand with the list and the first column gets extra room for names. On narrower screens, fields wrap in the same order as the headings. Other compact pages use the configured sidebar width limit for centering. Crossing below 768px closes the sidebar drawer automatically. Returning to desktop restores the saved expanded or collapsed choice without a reload.

**Список** and **Вигляд** stay together beside the document actions on the right when the title and controls fit on one row. When controls wrap below the title, the preferences stay at the start of that row, with spare space before the document actions. The view selector remains available when resizing through desktop, tablet, and phone widths; its label stays visible below the native 768px breakpoint when the header has at least 480px of space. Narrower mobile layouts use its native icon button. The header check also covers fresh mobile loads and keyboard access to both menus.

List filter fields pack side by side. On desktop, Filter and Sort move below the fields when they would take too much room on the first row. Expanded mobile filters also pack into rows beneath the quick controls.

Use **Filter** on a list to edit fields, operators and values. On **Stock on hand**, **Orders** and query reports, change the controls above the results. Open **Saved Filters** (bookmark), enter a name and choose **Save filters**. Select a saved name to apply it. To update a preset, change the conditions on the page and use the save icon beside its name. Updates and deletions require confirmation. Each page keeps its own presets in your Frappe account across browsers. Presets leave columns and sorting alone.

Select the pin beside a preset to make it your **Default** for that page. It applies the next time you open the page. Links with their own filters take precedence. Pin another preset to switch defaults or unpin the current one to keep it for manual use. Editing the conditions on the page leaves the default unchanged until you update the saved preset. Run `node apps/warehouse_core/tests/check_filter_presets_ui.cjs` on the demo to verify this workflow.

The MTech header logo opens the selected ERP home, including the logo beside the sidebar's module title. Its tooltip and accessible label identify that destination. Other apps retain All apps (`/desk`). The title and dropdown arrow still open the sidebar menu.

The POS opening popup includes **Назад** and a Close button; Escape also returns to the previous Desk page (or the configured Overview homepage when opened directly). Leaving does not submit an opening entry. Browser navigation dismisses the popup, and returning to POS checks for an opening entry again. `public/js/pos_navigation.js` keeps native submission and validation intact; run `node scripts/check_pos_navigation.cjs` against the running site to verify cancellation, re-entry, browser navigation, and mobile controls.

Desktop popups keep the module navigation and inner side subpane visible behind the modal backdrop, including on POS and other pages that normally hide them. Closing the last popup or minimizing it restores the page's normal navigation visibility without changing saved sidebar preferences. Mobile retains its drawer layout. `public/js/dialog_navigation.js` applies this shared policy; run `node scripts/check_dialog_navigation.cjs` to check POS, nested dialogs, Settings, responsive controls, and layout restoration.

All Desk dialogs open horizontally and vertically centered in the viewport, including Edit Sidebar and Profile Settings. Tall dialogs remain reachable by scrolling from the top margin, and minimized dialogs keep their native bottom-edge position. All Desk dialogs use normal-width scrollbars when their content overflows, including Profile Settings and nested popup panels on smaller screens. Scrollbar space is reserved by the native page scroll area and settings panels to reduce layout shifts; the outer document does not reserve a second gutter. Background scrolling stays locked while a popup is open. Settings uses the available desktop width up to 1024px, wraps header actions, and stacks profile details and fields as the content pane narrows. Below 768px, settings tabs move above the content in a horizontally scrollable row. `public/css/dialog_scrollbars.css` applies the shared styling.

Every Desk page header includes **Вигляд**, with **Тема оформлення** (light, dark, automatic) and **Макет** (compact, full width). Full width fills the available area beside any page sidebar. Changes apply immediately through the same native controls as User Settings: theme is saved for the signed-in user and layout uses the existing browser preference. The menu reads current preferences each time it opens, supports keyboard navigation, and closes when switching pages. `public/js/page_appearance.js` keeps the button outside page-specific actions so form/list refreshes retain it, and places it in the separate All apps navbar too. Run `node scripts/check_page_appearance.cjs` with Playwright available to verify header coverage, Settings synchronization, persistence and keyboard/mobile behavior against the running site.

**Appearance → Edit page layout** lets each user drag module and form tabs or move them with Alt + arrow keys. To reorder sections within a form tab, drag the dotted grip at the left of a section or focus the grip and press **Alt + ↑** or **Alt + ↓**. Grips appear when at least two sections are available.

Sidebar pins appear only under **Appearance → Edit page layout**. In the expanded sidebar, the single gray **Unpin** button on the right moves a link into **More** immediately. Open **More** and select **Pin** to bring a link back. Links that started in **More** move above the group. Unpin a dropdown heading to hide the entire menu, including **More** itself. Hidden menus stay outlined in the editor so you can pin them again. **Save layout** remembers the sidebar across pages of this module for your account in this browser. **Cancel** discards the preview and **Reset** restores the module's original arrangement. Run `node apps/warehouse_core/tests/check_sidebar_pins_ui.cjs` on the laptop demo with all modules enabled.

In edit mode, right-click a sidebar link or dropdown heading (or focus it and press **Shift + F10**) and choose **Pin … to Overview**. On a phone, press and hold the gray pin. Use the same menu to remove a shortcut. These shortcuts are saved immediately, even if you cancel layout edits. A pinned dropdown appears as a separate collapsible group with its module name, such as **Stock · More**. The arrow opens or closes the menu. Unpin the group from either sidebar. Individually pinned links stay in **Pinned**.

- **Unpin** hides an optional item when you save the layout. To restore it, reopen **Appearance → Edit page layout** on the same page, find the dashed outline where the item was, select **Pin**, then **Save layout**. This works for fields, sections, tabs, comments, activity, filters, list columns, workspace cards, charts and panels.
- **Unpinned buttons** stay available in the page's **⋯** menu. On **Orders**, one pin hides **Full list** and **New order** together. You can still run either command from **⋯** or pin it individually to the toolbar. The same applies to action and filter buttons on **Stock on hand** and **Buying**, and to individual buttons on forms. The menu follows the current tab and your permissions.
- **Make required for everyone** (asterisk) sets a site-wide field rule when you save the layout. Only a **System Manager** with write access can add or remove these rules. Every user must supply a value, check a required checkbox or add at least one row to a required table. The server checks document saves, including API requests. Fields with conditional visibility or editability are excluded. Asterisks on sections, tabs and columns still control personal visibility only.
- **Make optional for everyone** (circled minus) removes the administrator’s rule. System requirements are locked. Personal layout resets preserve shared requirements. Legacy browser-only field requirements are ignored.

In record lists, **Stock on hand**, **Orders**, all four **Buying** tabs and query reports such as **Daily Dispatch List**, right-click any column heading to open **Columns**. Check a column to show it or uncheck it to hide it. Lists keep the main record link and required columns visible. Each report remembers its own selection and keeps at least one column visible. Changes save immediately for your account in this browser unless you are editing the page layout.

Column order is locked until you open **Appearance → Edit page layout**. In lists, workspace tables and reports, drag the six-dot grip on a column heading or focus it and press **Alt + ←** or **Alt + →**. **Save layout** keeps the new order and visibility. **Cancel** discards the draft. **Reset** previews the default layout.

Each **Buying** tab keeps its own column order. The same grips work in form grids, support tickets, packing and return progress, assembly details and chart data tables with at least two movable columns. Record links in workspace tables, row controls and pinned grid fields stay in place. Moving a column leaves document values unchanged.

Use the pin beside a column name to show or hide it. Hidden columns stay outlined in the editor so you can restore them. The asterisk keeps the column visible in your layout without changing which values the document requires. A lock protects mandatory grid fields and the last visible report or grid column.

**Save layout** stores the arrangement for this account in this browser and applies any field rule changes to everyone. Form layouts apply to every record of that type. Hiding a filter keeps its value. **Reset** previews the original page and module bar until saved. **Cancel** or leaving the page discards the draft. Run `node apps/warehouse_core/tests/check_layout_ui.cjs` against the laptop demo with all ERP modules enabled to check these controls.

The desktop module menu is fixed at the top. It keeps module labels visible and scrolls horizontally with its arrows, mouse wheel, or trackpad when needed. Saved left-panel and floating preferences are ignored without changing User records. The inner module sidebar stays on the left.

**Пошук** and **Сповіщення** stay in the top panel at every screen width and never appear in the left menu. The top module layout places them beside the user avatar; mobile places them at the top right of the page header. These are the native controls, retaining search, notification counts, and access settings. Notifications open beneath the controls on the right. Narrow screens use icons with accessible labels.

Inner sidebar sections remember their expanded or collapsed choices in this browser, separately for each module. Choices survive reloads, module switches, and collapsing/reopening the panel; highlighting the current page respects an explicitly collapsed group. `public/js/navigation_sections.js` repairs upstream section-state overwrites. Run `node scripts/check_navigation_sections.cjs` against the running local container for regression checks.

The inner sidebar's module dropdown sits at the bottom, outside the scrolling navigation list, and opens upward. Account access stays in the inner left sidebar on mobile and in the module panel on desktop. The module trigger's chevron points upward. **Допомога / Help** lives in the user menu, below **Reload**, with the existing page-specific and site help links; it is absent from the module dropdown beside **Редагувати бічну панель**.

The **Огляд** dropdown also offers **Редагувати бічну панель**, with the shared width and automatic text-fitting settings; its section links remain generated from the overview. Sidebar width is adjusted only through the **Максимальна ширина бічної панелі (пікселі)** slider in **Редагувати бічну панель**. The expanded panel has a 100px minimum and a 400px maximum. The default selected maximum is 400px with text fitting enabled. Desktop window space can reduce the displayed width to reserve at least 320px for page content. Mobile uses the same saved width and text fitting; its overlay drawer only reduces the displayed width when necessary to leave a 60px backdrop area for click-away dismissal. A narrow viewport never overwrites the saved maximum. The adjacent pixel input supports exact values and up/down arrows; it stays synchronized with the slider. Changes preview immediately and are remembered per user in this browser. The **Підлаштовувати ширину під найдовший текст, не перевищуючи вибраний максимум** checkbox is enabled by default and fits the current module's labels, including nested entries, within the slider's maximum. Existing preferences receive the 400px maximum and enabled text fitting once; later width and checkbox choices are remembered. Turning it off restores the selected width. The editor stays centered while adjusting the sidebar. The right edge has no resize control; the arrow still expands and collapses the panel.

Opening a submenu group from the collapsed sidebar keeps it near the cursor and reveals its entries directly below, within the panel's scrolling limits. Near the bottom edge it moves up enough to show the first entry. Keyboard activation uses the same positioning. Select an entry to open its page. Run `node scripts/check_navigation_group_reveal.cjs` with Playwright available to verify positioning, group access, and destination selection in Sales and Accounting.

Below 768px, the workspace picker becomes a left overlay drawer with full-width labeled module rows. Its 44px menu button stays beside the current page title. Tap the button or swipe right from the first 32px of the left edge to open it; swipe left, tap Close or the backdrop, select a module, or press Escape to dismiss it. The drawer begins below the title row, leaving the current page name visible without shifting the page. Vertical scrolling, swipes within page content, and multi-touch gestures do not open it. Keyboard focus stays within the open drawer and returns to its menu button on dismissal. The module list scrolls independently on short screens. Returning to desktop restores the fixed top bar.

On mobile, the avatar and user-name link stay together at the bottom of the inner left sidebar. The workspace drawer contains module navigation without a duplicate account row. The account menu opens above the sidebar footer and retains native keyboard access.

Every module also retains its existing inner-sidebar toggle beside the page title: right to expand and left to collapse. On mobile, dismiss the separate sidebar by tapping its backdrop or using the sidebar keyboard shortcut. `public/js/navigation_mobile.js` supplies the responsive workspace behavior; run `node scripts/check_mobile_dock.cjs` to verify overlay placement, swipe direction, title visibility, keyboard, touch, routes, and attached desktop restoration.

Both navigation panels scroll independently with the mouse wheel or trackpad, without visible scrollbars. Up/down buttons appear above and below an overflowing list and scroll by most of the visible list height; they disable at the corresponding end. The expanded inner sidebar keeps its labels and cannot be resized below 100px. Its native collapsed rail retains 40px square targets; the arrow restores the expanded panel. Navigation tooltips show the full item text when a label is truncated; fully visible labels stay quiet, and icon-only controls keep their tooltips. On mobile, the user name stays to the right of the avatar in the inner left sidebar, truncating when needed; the mobile workspace drawer contains no duplicate account row. The top panel also shows the name to the left of the avatar when it fits without making the module menu scroll; narrower widths keep the avatar alone. User labels preserve the full surname and abbreviate the first and middle names: **Шевченко Т. Г.** in Ukrainian and **T. H. Shevchenko** in English. Formatting uses the profile’s separate name fields, preserves their spelling, and leaves accounts without a surname unchanged. Hovering a truncated name reveals the full name; an abbreviated name that fits stays quiet. Run `node scripts/check_user_navigation.cjs` to verify language order, initials, responsive placement and menus without changing User records.

On desktop, **Appearance → Collapsed sidebar** offers **Icons only** (the default 56 px strip) and **Hide completely**. Choosing either option minimizes the panel immediately. Opening a group from the icon strip temporarily shows its links. Selecting a link returns the sidebar to icons.

Use the button to the left of the page title to expand the sidebar. Choose **Appearance → Edit page layout** to show the pins. A manually expanded sidebar stays open by default. Turn on **Collapse after selection** to return to the chosen collapsed view after selecting a link. Both preferences are also available in **My Settings → Appearance** and are saved per user in this browser. Phones keep the overlay drawer.

Chart redraws safely replace temporary animation SVGs when the window or chart container resizes. `public/js/chart_rendering.js` prevents Frappe Charts from removing a detached SVG and stops old animation timers from restoring an obsolete drawing. Animation options and chart values are preserved. Run `node scripts/check_chart_rendering.cjs` to exercise entry/update animations, resize observers, and orientation changes, and `node scripts/check_header_layout.cjs` for the responsive Desk regression.

Tutorial videos are removed across Desk: onboarding thumbnails/players, video help links, and Item/BOM video help. Written onboarding instructions, actions, and progress remain available. The install/migrate hook clears both onboarding video fields, and `public/js/tutorial_media.js` prevents tutorial media from rendering or loading again, including lazily loaded help.

The demo uses Ukrainian (`uk`) for the system and Administrator interface. Vector ERP includes over 20,000 catalog entries covering navigation, forms, reports, settings, imports, printing, help text and validation messages across Frappe and ERPNext. Technical identifiers and business records remain unchanged. The catalog combines a pinned community translation with the installed Ukrainian pack and project corrections. Each user can select their language in **Мої налаштування → Мова**. **Налаштування системи → Мова** controls the fallback. See [catalog provenance, coverage and maintenance](apps/warehouse_core/warehouse_core/translation_sources/PROVENANCE.md).

Studio's home, app dialog and editor navigation use the active language. Flow's chat and settings also use the active language. Review new and changed screens on every update. The laptop release checks the installed versions, the packaged Ukrainian dictionary, and newly untranslated catalog entries.

Ukrainian Desk loads the current site translation catalog as a versioned browser resource. Catalog changes, including saved Translation overrides, get a new URL on the next normal refresh. If the resource fails to load, Desk retries with translations in the page. Run `node scripts/check_desk_translations.cjs` against the laptop demo to verify caching and fallback.

In **Налаштування варіантів товару → Копіювати поля до варіанта**, the field table and editor display translated Item labels. The saved `Variant Field.field_name` values remain internal identifiers; the unlabeled UOM conversion table uses **Дані перерахунку одиниць виміру**.

Settings forms also translate sidebar headings, field hints, navigation/portal captions and POS field selectors. Displayed captions round-trip their original stored keys when left unchanged. Routes, API parameters, naming patterns, business records and role assignments remain intact. The 2026-10-14 settings review covers metadata for 41 settings forms and records 36 wording corrections in `translation_sources/settings_review.json`. Run `node scripts/check_settings_ui.cjs` to verify caption editing and identifier preservation.

The product name is **Vector ERP** in English and **Вектор ERP** in Ukrainian. The internal Frappe app/package remains `warehouse_core`. Its operations screens now live under **Вектор ERP → Склад**, under **Відправлення** and **Ще**. The former Warehouse Core workspace is retained as hidden configuration; document identities and permissions are preserved. MoySklad references describe the external source system and its migration IDs.

The Desk home screen displays the ERPNext app as **Вектор ERP** in Ukrainian and **Vector ERP** in English, beside **Фреймворк**. This display title is applied through Warehouse Core's session boot hook; ERPNext's app identifier, routes, permissions, and business records stay unchanged.

Interface references to ERPNext use **Vector ERP** in English and **Вектор ERP** in Ukrainian, including settings, onboarding, About headings and field help. These are catalog overrides applied during translation builds; upstream source keys, package/version identifiers, documentation links and example code remain intact. The company MTech icon is retained on the Vector ERP tile.

The framework app and sidebar heading use **Framework** in English and **Адміністрування** in Ukrainian. Its link appears directly above Settings in both ERP user menus instead of inside the settings dialog. In Framework, that entry becomes **Return to MTech ERP / Повернутися до MTech ERP** and opens the ERP dashboard. The top-left **Return / Повернутися** button has the same destination; both controls show the MTech mark with a small return arrow in its bottom-right corner. The internal `frappe` application and existing navigation identities are retained.

The Vector ERP app icon uses the blue M from the [company's original logo](https://mtech.com.ua/wp-content/uploads/2015/09/mtech-logo.png). `public/images/mtech-mark.svg` selects the M with an SVG viewport and embeds the original artwork, so the icon needs no external request. The unmodified source is kept as `mtech-source-logo.png` beside it. The boot hook supplies a content-versioned asset URL.

Selected module icons and the Dashboard mark use the exact dominant colour sampled from the displayed app logo: **#248CC8** for MTech. Both icon tones use the same opaque colour, without lightening or darkening it. Unselected icons remain neutral. The Framework return button uses the original 24px MTech logo and a separate theme-aware corner arrow, so the M has the same proportions as the ERP icon. `public/js/navigation_logo.js` ignores transparent pixels and neutral backgrounds, caches colours per image URL for the browser session, and follows logo source changes; monochrome or unreadable images fall back to the theme's neutral ink. Run `node scripts/check_navigation_logo.cjs` with Playwright available to check exact logo colours, light/dark themes, stale image loads and navigation without saving branding changes.

Vector ERP uses the **Flow** mark, a blue and teal ribbon V, in `public/images/vector-mark.svg` for the All apps loading screen and login/app logo. The browser favicon uses the MTech ERP company M from `public/images/mtech-mark.svg`. When opening or refreshing an app page, the loading screen uses that app's icon: the company M for Вектор ERP and the Framework icon for Framework. The website-context hook resolves the requested route from the user's permitted navigation and embeds the icon in the initial server HTML, before Desk JavaScript loads. Pages without a selected app retain the Vector mark.

## Run locally on Windows

Requires Docker Desktop running Linux containers, Docker Compose, and Python 3.

```powershell
.\scripts\erp.ps1 start
.\scripts\erp.ps1 status
.\scripts\erp.ps1 logs
python scripts/check_local.py
```

The first run downloads ERPNext, builds our app into the image, and creates the site. The `create-site` service installs/upgrades Warehouse Core and runs migrations. Wait for it to exit successfully and `http://localhost:8080/login` to respond before using the site.

- Address: http://localhost:8080
- Admin sign-in uses `ADMIN_LOGIN_EMAIL` in the private `.env` file. Set it to an email unused by any other account and recreate the backend with `docker compose up -d --no-deps backend`. When set, the email replaces `Administrator` for password sign-in. A blank or missing value restores the default login. The internal user ID stays `Administrator` and the profile's contact email is unchanged.
- Password: `ADMIN_PASSWORD` in the local `.env` file
- Site name inside containers: `frontend`
- Local image: `vector-erp:0.1.0`. The Dockerfile pins the [upstream build](https://github.com/frappe/frappe_docker/actions/runs/50609315094/job/156172987760) for ERPNext 16.64.0 and Frappe 16.67.1 by digest. The same ERPNext tag has also shipped with other framework versions.
- Desk shows **New updates are available** only to `notuxius@gmail.com`. A user with that ID takes precedence over the `Administrator` sign-in alias. The separate refresh prompt after deployment stays available to all users.

**Dependency security fixes.** GitHub Dependabot security updates are enabled for this repository. Version updates are off. Dependabot pull requests run the offline suites and a disposable ERPNext demo with read-only access. A separate workflow merges a single signed bot commit only when it changes supported dependency manifests or lockfiles, is based on current master and passes both suites. Conflicts, extra files, missing patches and failed tests need review. If version updates are enabled later, review the merge policy first. Merges do not tag, publish or deploy a release. The laptop and owner approval process still applies.

The ERP and photo tools share [Pillow requirements](infra/pillow-requirements.txt). For [GHSA-rr9w-vmjp-9cg9](https://github.com/advisories/GHSA-rr9w-vmjp-9cg9), the [upstream fix](https://github.com/python-pillow/Pillow/pull/10641) is available in the Pillow project's 13.1 development wheels. New installs prefer a stable 13.1 release when available. Remove the nightly link when switching to a stable pin. Frappe's original dependency pins are adjusted in the Docker build and checked with `pip check`.

**Local testing and remote releases.** On the configured Windows demo, run `.\scripts\erp.ps1 autodeploy` once. The watcher starts now and at sign-in. The watcher needs Git, Node.js and Python with Kyiv time zone data (the project virtual environment includes it). While Docker Desktop and the demo are running, it checks the ERP app, infrastructure, Compose, gateway, relay, Telegram Worker and shared bot content every 20 seconds, including uncommitted edits. Two matching scans trigger one build. It backs up the site with files and the spending ledger, applies the local migration, and verifies login, installed code, rollback-only transactions and the spending guard. The VPS runs the live Telegram relay. The laptop can enable spending through the same guard for the opt-in local Flow pilot. See [AI spending control](docs/ai-spending-control.uk.md).

Test at [the local Stock workspace](http://localhost:8080/desk/stock). Get the verified semantic release version with `python scripts/local_release.py --candidate`. Versions start at `0.1.1` and the patch number increases automatically for each changed deployment (`0.1.2`, `0.1.3`, …); an unchanged, healthy deployment keeps its version. Release-script changes also trigger verification. The persistent counter is `.artifacts/local-release/version.json`: preserve it alongside release records when moving the laptop environment. Failed attempts consume a number but have no verified release ID; inspect `.artifacts/local-release/deploy.log`, fix the issue or run `python scripts/local_release.py` to retry. The watcher leaves a stopped demo stopped. To disable it, remove **Vector ERP local deploy** from the Windows Startup folder and sign out.

**Interface language.** Open your profile menu and go to **Settings → Preferences → Change Language**. Select **Українська**, **Русский**, or **English** and save. Vector ERP reloads the current page and saves the choice to your account. The website sign-in page uses the site's default language.

On the [sign-in page](http://localhost:8080/login), choose **Light**, **Dark**, or **System**. System is the default and follows device changes immediately. The browser remembers this choice for sign-in and password recovery. Your account’s Desk theme stays separate.

For a release that needs a minor or major bump, run `python scripts/local_release.py --version MAJOR.MINOR.PATCH` on the laptop, using a version newer than the current counter. The **About System** dialog shows the semantic release version in the **Vector ERP** row. The release build embeds that version in the ERP image and verifies it before publishing a candidate. Tag stable releases as `vMAJOR.MINOR.PATCH` after approval.

**Contabo deployment.** Publish a stable GitHub release from `master` matching the verified laptop version. Keep the laptop demo online until its hidden staging helper has exported and transferred the tested images. After all release checks pass, open the [release workflow](https://github.com/notuxius/vector-erp/actions/workflows/release.yml), select **Review deployments** and approve **contabo-production**. Only the owner can approve. GitHub Actions then starts the backup, isolated rehearsal, production migration and live checks. See [deployment and recovery](ops/contabo/README.md) for the staging log, verification steps and failure handling. The Telegram Worker remains a separate release.

Before the first Contabo cutover with this image, verify that only the trusted HTTPS proxy can reach the frontend and that it overwrites `X-Forwarded-Proto` with `https` and passes the original Host. Set `TRUST_UPSTREAM_FORWARDED_PROTO=on` in the VPS environment or the frontend's Compose override. Leave it off for direct HTTP on the laptop. Verify a signed-in Socket.IO connection through the public HTTPS URL after cutover.

The proxy rejects mismatched origins at the HTTP handshake. When the initial Socket.IO polling request omits Origin, the proxy reconstructs it only for requests marked `Sec-Fetch-Site: same-origin`. Frappe reads `webserver_host` and `webserver_port` from the image's bench `config.json` so Socket.IO authenticates against `backend:8000` inside Docker. The upstream resolver check runs during the build and at websocket startup. Keep any overrides in `sites/common_site_config.json` consistent with that address. `infra/patch_realtime.py` keeps the Flow browser connection on the public origin. `check_local.py` checks both local hostnames and rejects mismatched hosts, schemes and ports.

The current laptop company is **MTech**, matching its brand and logo. Ukraine, the Ukrainian interface, two warehouses, and UAH/USD are confirmed by the latest written answers; the demo's base currency remains UAH. Real-user count (7 versus 9), base-currency policy, legal/bank/tax details and actual records are still pending. The user has authorized clearly labeled examples for unknown settings. A new production site will use the actual client records and accounting settings. See [confirmed requirements](docs/client-requirements.uk.md) and the original [questionnaire](docs/client-discovery.uk.md).

The existing company name is restored from **ТОВ «ЕМ ТЕК»** to **MTech** with the explicit, repeatable `warehouse_core.company_identity.apply(dry_run=False)` migration. The app remains **Vector ERP / Вектор ERP** and the logo/brand remains **MTech**. The company abbreviation `MTech` is retained in account and warehouse identifiers. The three working warehouses are **Основний склад**, **Додатковий склад**, and **Виробничий склад**. Native renames preserve links and defaults, refuse collisions and merges, and compare record identities, ledger amounts, stock quantities, external MoySklad IDs, hierarchy, roles, user permissions and sharing before and after. Use `apply()` to preview and `apply(dry_run=False, rehearsal=True)` to test with rollback; the migration never runs automatically during installation. Legacy demo rename entry points delegate to this checked migration. Historical audit records retain former names.

The explicit local migration `warehouse_core.sales_directory_names.apply(dry_run=False)` renames the sales root to **Відділ продажів**, the sample service person to **Сервісний спеціаліст** (removing DEMO), and the territory records to **Усі території**, **Україна**, and **Решта світу**. Native renames preserve document links; the migration checks tree structure, native links, balances, quantities and roles, refuses collisions, and can be repeated. No records are deleted. Sample seeding reuses these localized names when present.

On a new empty sandbox, opt in to the same demo setup with:

```powershell
.\scripts\erp.ps1 demo
.\scripts\erp.ps1 verify
```

`demo` refuses to run if the site contains another company. It reuses existing demo records and never resets stock or duplicates the opening entry. `verify` runs real submitted transactions using a temporary product, then rolls them back. It also verifies source-ID uniqueness, insufficient-stock rejection, and role boundaries. Run it only on the demo site. It does not test jurisdiction-specific accounting compliance or client integrations.

```powershell
.\scripts\erp.ps1 stop
.\scripts\erp.ps1 backup
```

Stopping preserves data. Database and site files live in Docker volumes under the `vector-erp` project. `backup` copies database, files, and the generated site configuration backup to an ignored local directory. Keep `.env` and backups private; verify a restore before relying on backups for production. Do not run `docker compose down -v` unless deliberately deleting this sandbox.

The existing local sandbox was migrated to `vector-erp` on 2026-10-13 by copying its stopped data volumes after a full backup. The original `moj-sklad-erp_*` volumes remain as recovery snapshots and are not used by the running project. Fresh installations use only `vector-erp_*` volumes.

Only the web interface is published, bound to `127.0.0.1`. This is a local evaluation environment, not a production deployment. Production hosting, HTTPS, recovery, and integration secrets will be handled after requirements are known.

## Implementation approach

On the laptop, users with Flow access can open its panel on the current Desk
page with **Open Flow** at the bottom right or visit the
[standalone page](http://localhost:8080/flow). Production System Managers can
open the [standalone Flow pilot](https://erp.mtech.com.ua/flow). Both pilots use
the guarded GPT-6 Luna model and a read-only warehouse agent. The existing
[Knowledge Base](http://localhost:8080/desk/knowledge-base) continues to use its
article permissions.
All model calls must pass through the internal spending gateway.
See [AI spending control](docs/ai-spending-control.uk.md) and the
[archived Vectoria chat guide](docs/ai-chat.uk.md).

The current client questionnaire is [open questions in Ukrainian](docs/moysklad-questionnaire.uk.md); [confirmed sales and reservation answers](docs/client-answers-2026-10-20.uk.md) are kept separately. Preserve question IDs when recording subsequent answers.

The custom Frappe app is in `apps/warehouse_core`. Company-independent configuration is applied during installation and migrations. Existing workspace and role-profile edits are preserved; app-owned custom fields are reconciled. Demo data is never created by install/migrate hooks. App code is baked into the same image used by web, workers, scheduler, and websocket containers; restarting does not discard it.

ERPNext's existing document validation, permissions, stock ledger, and accounting ledger remain authoritative. No separate stock counter or parallel accounting engine is introduced. The full MoySklad migration scope is approved; implementing and rehearsing the source adapter requires the export files. Print layouts are ready for review; actual legal/bank/tax details remain to be supplied. Domestic Nova Poshta integration requires the client's API key and sender setup; see [setup and scope](docs/nova-poshta.uk.md). Carrier calls have mocked integration coverage; live account acceptance is still required.

Warehouse Core repairs the obsolete Quality Management **Review** query bundled with ERPNext 16.50.0: it filters actions by their current `review` link instead of the removed `document_type` field. The install/migrate hook changes only the known legacy query, preserving report roles and custom queries. `verify` checks filtering with rolled-back fixtures; `check_local.py` checks the authenticated report endpoint.

[Migration plan](docs/migration-plan.md) distinguishes confirmed requirements from assumptions and describes the first acceptance checks.

## Upstream provenance

`compose.yaml` is adapted from Frappe Docker's `pwd.yml` at commit `2b26e9ab8d751e5ea33bb7b930aea3550bb81ded`. The original is retained in `infra/upstream-pwd.yml` with its license. Changes add generated environment credentials, localhost-only publishing, database readiness dependencies, fail-fast bootstrap commands, and the custom app image/install/migration lifecycle.

- https://github.com/frappe/frappe_docker
- https://docs.frappe.io/erpnext/data-import
- https://docs.frappe.io/erpnext/stock-reconciliation

## License

Vector ERP’s original application code is available under the [MIT License](LICENSE). The derived Ukrainian translation catalog is GPL-3.0-or-later, as described in its [provenance notice](apps/warehouse_core/warehouse_core/translation_sources/PROVENANCE.md) and [license text](apps/warehouse_core/warehouse_core/translation_sources/LICENSE.erpnext-uk). The Frappe Docker files and adaptations retain the [Frappe Docker MIT notice](infra/LICENSE.frappe_docker).
