import { test, expect } from '@fixtures/rstudio.fixture';
import { requireAiCredentials } from '@utils/ai-credentials';
import { setupPositAssistantChat, annotateVersions } from './_chat-setup';

test.describe('Chat WebSocket URL', { tag: ['@ai', '@chat'] }, () => {
  requireAiCredentials(test, 'positai');

  test('WebSocket URL includes correct path prefix', async ({ rstudioPage: page }) => {
    // A cold worker installs the assistant here before the live chat turn.
    test.setTimeout(300000);
    const { chatActions, chatPane, versions } = await setupPositAssistantChat(page);
    annotateVersions(versions);

    // ChatPresenter.loadChatUI passes the backend's URL as wsUrl. Read the
    // path from the active frame, even if a previous suite started the
    // backend and no new status RPC was necessary.
    const wsPath = await chatPane.chatRoot.evaluate(() => {
      const url = new URL(location.href).searchParams.get('wsUrl');
      return url ? new URL(url, location.href).pathname : '';
    });
    expect(wsPath).toContain('/ai-chat');

    // On Server behind a subpath proxy (e.g., www-root-path=/rstudio),
    // the page URL path starts with the root prefix. The WebSocket path
    // must include the same prefix so cookies are scoped correctly.
    // See: https://github.com/rstudio/rstudio/issues/17249
    //
    // On Desktop or root-level Server, there's no prefix to check.
    const pageUrl = new URL(page.url());
    const pathSegments = pageUrl.pathname.split('/').filter(Boolean);

    // The first segment is the root path prefix unless it's a known
    // RStudio path segment ('s' for Workbench sessions, 'p' for port-mapped).
    if (pathSegments.length > 0 && !['s', 'p'].includes(pathSegments[0])) {
      const rootPrefix = '/' + pathSegments[0];
      expect(wsPath).toContain(rootPrefix);
    }

    // Prove the WebSocket actually works -- send a message and get a response.
    // If the URL is wrong, the WebSocket won't connect and this will fail.
    const initialCount = await chatActions.sendChatMessage('Say hello in one word');
    const newCount = await chatActions.waitForResponse(initialCount);
    expect(newCount).toBeGreaterThan(initialCount);
  });
});
