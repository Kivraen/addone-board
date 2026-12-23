import { Component, ErrorInfo, PropsWithChildren, ReactNode } from "react";

import { MessageScreen } from "@/components/app/message-screen";
import { Button } from "@/components/ui/button";
import { crashReporter } from "@/lib/observability";
import { resetPersistedAppUiState } from "@/store/app-ui-store";

function Fallback(props: { error: Error; resetErrorBoundary: () => void }) {
  return (
    <MessageScreen
      body="Try again. If it keeps happening, reset the screens. Your account and boards stay as they are."
      detail={props.error.message || undefined}
      title="Something went wrong"
    >
      <Button label="Try again" onPress={props.resetErrorBoundary} />
      <Button
        label="Reset the screens"
        onPress={() => {
          void resetPersistedAppUiState().finally(() => {
            props.resetErrorBoundary();
          });
        }}
        tone="secondary"
      />
    </MessageScreen>
  );
}

interface InternalBoundaryProps extends PropsWithChildren {
  children: ReactNode;
}

interface InternalBoundaryState {
  error: Error | null;
}

class InternalErrorBoundary extends Component<InternalBoundaryProps, InternalBoundaryState> {
  state: InternalBoundaryState = {
    error: null,
  };

  static getDerivedStateFromError(error: Error): InternalBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("AppErrorBoundary", error);
    crashReporter.captureHandledException(error, {
      area: "app_error_boundary",
      feature: "render",
      extra: {
        component_stack: errorInfo.componentStack ?? null,
      },
    });
  }

  resetErrorBoundary = () => {
    this.setState({ error: null });
  };

  render() {
    if (this.state.error) {
      return <Fallback error={this.state.error} resetErrorBoundary={this.resetErrorBoundary} />;
    }

    return this.props.children;
  }
}

export function AppErrorBoundary({ children }: PropsWithChildren) {
  return <InternalErrorBoundary>{children}</InternalErrorBoundary>;
}
