# Trace a shipment field to PostgreSQL

From the repository root, run as a regular user on macOS or Linux with Node 24, npm, Git, a JDK 21, curl and unzip.

```sh
sh demo/browser-sql/start.sh
```

The first run downloads Joern 4.0.564 (2.1 GB), the JDBC driver, Playwright MCP, Chromium and, if `initdb` is missing, PostgreSQL 16 binaries for supported platforms. Allow several GB of disk and memory. On macOS the script looks for JDK 21. Set `JAVA_HOME` to choose it explicitly. To reuse installed tools, set `JOERN_CLI` to the extracted joern-cli folder, `PG_BIN` to the folder containing postgres and initdb, `JDBC_JAR` to the driver file or `MCP_CLI` to Playwright MCP's cli.js. Use absolute paths.

![The inspector links In transit to the PostgreSQL statement, bind and two Java call sites](inspector.png)

## Try it

1. Open the **inspector** URL printed after indexing. Click **In transit** and **Trace to database**. The inspector shows the `/status` field, the API request, the SQL from the PostgreSQL log and the bind `$1 = '42'`.
2. Click **Open database trace**. Choose **Execute** for the Joern call to `statement.executeQuery()`. Select **Executed SQL** in the outline and choose **Read** for `row.getString("status")`. **Read source** opens the indexed Java code.
3. Select the **status** column. To check the data independently, change `WHERE FALSE` in the read-only query draft to `WHERE id = 42` and run it. This separate query should return **In transit**.
4. Back in the inspector, use **URL map** to open order 73. Trace **Lisbon**. The column changes to `destination`, the bind changes to 73 and the statement has a new request ID.
5. For a synthetic response, select a field, choose **Edit as mock**, change its JSON, then **Apply rules** and **Go**. A traced mock has no executed SQL. Use **Clear all** in **Mocks** and **Go** to restore live data.

The live browser expires after 15 idle minutes. The printed **saved** link reopens the initial capture while the demo runs. Press Ctrl+C to stop the processes and remove the temporary database, code index and dt home. Downloaded tools stay under `work/browser-sql` and the Playwright cache. All servers listen on loopback. Use this on a trusted local machine.

## Verify the workflow

```sh
sh demo/browser-sql/start.sh --verify
```

This starts a fresh stack, checks that a saved trace rebuilds, drives the inspector in a second Chromium instance, tests both orders, checks both Joern calls, queries PostgreSQL and tests a mocked response. It saves inspector.png and joern.png under `work/browser-sql/screens/`, then shuts down.

## What the evidence means

[Orders.java](service/Orders.java) serves the page and JSON from a JDK HTTP server. The launcher registers the GET route in a local service passport, indexes the exact Java revision with Joern, and reads the catalog from a new PostgreSQL cluster containing two sample orders. The application and dt use a SELECT-only login.

The service generates a UUID for each request and puts it in both the HTTP response and a SQL comment. The [local observer](evidence.js) accepts only the completed demo SELECT and its bind from the same PostgreSQL backend. It retains up to 500 matches in memory. The graph requires one route candidate, the matching revision, a unique Joern execution call and the corresponding named column read. Browser value matching and the field-to-column mapping remain candidate evidence. The PostgreSQL log confirms the statement and bind for the request.

Other services need their own trusted runtime evidence to show executed SQL. The default inspector works with captured HTTP, retained Joern analyses and catalog evidence. It does not enable database logging.
