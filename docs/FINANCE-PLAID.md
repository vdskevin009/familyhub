# Plaid bank account import (FH-FIN-036, #336)

FamilyHub links one Canadian institution at a time through Plaid Hosted Link. The private PC worker exchanges the token and reads just the selected accounts with Plaid’s cached Accounts endpoint. Finances shows the returned names, types, currencies and observed balances. An import timestamp records receipt by FamilyHub. Bank freshness remains unknown when Plaid does not establish it. Transaction history, holdings and transfers are outside this import. [Plaid Accounts](https://plaid.com/docs/api/accounts/) · [Hosted Link](https://plaid.com/docs/link/hosted-link/)

## Set up Production

1. On the [Plaid Dashboard](https://dashboard.plaid.com/), confirm the active **Trial** with remaining Items. Configure the personal-finance use case and enable **Account Select** on the default English Link customization. Bank accounts and cards initialize Transactions in Link. Investment connections initialize Investments. Plaid describes each product’s consent scope in Link. FamilyHub fetches account details and balances only. [Trial plan](https://support.plaid.com/hc/en-us/articles/16110110883479-How-are-Sandbox-Production-Trial-plan-and-Limited-Production-different) · [Plaid consent scopes](https://plaid.com/docs/link/data-transparency-messaging-migration-guide/#data-scopes-and-consent)
2. From the verified release checkout, run the script as the Windows user that runs the installed worker. Use the worker’s current private data directory. Enter the **Production** client ID and secret at its local hidden prompts.

   ```powershell
   .\scripts\Set-PlaidProduction.ps1 -DataDirectory '<existing private worker directory>'
   ```

3. Open the paired FamilyHub app and go to **Finances → Accounts → Bank connections with Plaid**. Select the connection type, then choose **Connect an institution**. Choose **Continue to Plaid**, select the institution and the accounts to share, and complete bank authentication there. Return and choose **Check connection and import**.
4. Verify the institution and expected number of accounts in the saved version. For subsequent reads, choose **Import latest available balances** for the same institution. The same observed balances reuse the existing capture. A missing account or provider failure preserves the previous snapshot.

## Private state and release acceptance

The Windows worker wraps the configuration, linked Item credentials and temporary Link state with the current user’s DPAPI. The PWA reads the official short-lived Hosted Link URL and minimized finance captures over the paired API. Captures store hashed account keys and no account mask. There is no public callback. Plaid captures have a separate file from imported historical versions so the previous worker can be restored without rewriting either history.

One connected Item per institution keeps scopes distinct. If the connection check reports an uncertain exchange, verify the Item in the Dashboard before attempting recovery. If the bank revokes access or changes its account IDs, preserve the existing snapshots and inspect the Item in Plaid. Automated reconnection is outside this release. An institution visible in Link still requires live verification of the selected accounts. Release acceptance requires the Pages build, paired worker capability, owner consent and independent readback of a real Production capture.

The trial’s production switches and credentials are configured privately after deployment. The protected configuration cannot verify the plan itself. Confirm the Dashboard still shows Trial before adding each new institution and review any future plan change separately.
