import { useGT } from "gt-react-native";
import { Modal, Pressable, View } from "react-native";
import { WebView } from "react-native-webview";
import { providerSignInNavigation } from "@t3tools/shared/subscriptionAccounts";

import { AppText as Text } from "../../components/ui/AppText";

/** Chrome mobile, without the WebView `wv` token, so the provider page can load. */
const PROVIDER_SIGN_IN_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

/**
 * Provider sign-in page for a selected host.
 * A loopback redirect is returned to that host. The page never receives the host's tokens.
 */
export function SubscriptionSignInSheet({
  authorizationUrl,
  onComplete,
  onCancel,
}: {
  readonly authorizationUrl: string;
  readonly onComplete: (callbackUrl: string) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const decide = (url: string) => {
    const decision = providerSignInNavigation(authorizationUrl, url);
    if (decision.action === "complete") onComplete(decision.callbackUrl);
    return decision.action === "allow";
  };
  return (
    <Modal animationType="slide" visible onRequestClose={onCancel}>
      <View className="flex-1 bg-background">
        <WebView
          source={{ uri: authorizationUrl }}
          style={{ flex: 1 }}
          userAgent={PROVIDER_SIGN_IN_USER_AGENT}
          originWhitelist={["*"]}
          setSupportMultipleWindows={false}
          onShouldStartLoadWithRequest={(request) => decide(request.url)}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Cancel sign-in`}
          className="min-h-11 items-center justify-center border-t border-border-subtle px-4 py-3"
          onPress={onCancel}
        >
          <Text className="text-base text-foreground">{gt`Cancel`}</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

export function signInNavigationDecision(
  authorizationUrl: string,
  navigation: { readonly url: string },
) {
  return providerSignInNavigation(authorizationUrl, navigation.url);
}
