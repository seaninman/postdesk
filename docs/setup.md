# Your first Postdesk draft

After [local installation](../README.md#run-locally), choose an owner password and select **Create workspace**. On [Cloudflare](cloudflare.md), protect the workspace with Access first, then sign in to Postdesk using the owner password you set at deployment. The local demo uses fictional accounts and skips setup.

An empty private workspace opens **Getting started** under **Write**. No social account is required to explore the interface. Choose **Skip setup** to look around. Before you have drafts, choose **Write → Drafts → Show setup guide** to reopen it. The guide remembers your progress in this browser tab.

1. **Account.** Choose a connection and select **Add account**. For X API or LinkedIn, follow the [provider instructions](providers.md) and confirm the profile in the authorization prompt. X may charge for API use. To start without developer credentials, choose **X in your browser**, enter the display name and handle, then select **Add X account**. This saves a label. You choose the active account and post manually on X. Select **Continue setup**.
2. **Agent (optional).** Choose **Write it myself** to skip this step. To let an agent prepare drafts, choose **Set up an agent**, name it, select only the accounts it needs and create a draft-only key. Use the local key file or store the one-time cloud key in a secret manager. Follow a [connection guide](agents.md#pick-a-connection) to configure and test the client. Keep secrets out of chat.
3. **Draft.** Check the destination and select **Create first draft**. This opens an empty draft in the editor. The guide never changes API delivery, schedules a post or sends a post. Review [delivery settings](operations.md#enable-api-delivery) separately before enabling API publishing.

After setup, use **Accounts** or **Agents** to manage connections. Configured workspaces open **Analyze** on a normal page load. Switch to **Write** to continue editing.
