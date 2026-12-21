import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createBrowserRouter, isRouteErrorResponse, Navigate, RouterProvider, useRouteError } from "react-router"
import { NotFound, RouteError } from "@/components/blocks/app-errors"
import { ConfirmProvider } from "@/components/blocks/confirm"
import { ThemeProvider } from "@/components/blocks/theme"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { AppProvider } from "@/context/app-context"
import { AuthProvider } from "@/context/auth-context"
import { useDocumentTitle } from "@/lib/document-title"
import { vocab } from "@/lib/vocab"
import { ArchivesPage } from "./pages/archives"
import { ChatPage } from "./pages/chat"
import { DashboardPage } from "./pages/dashboard"
import { GraphPage } from "./pages/graph"
import { HelpLayout, HelpSection } from "./pages/help"
import { JobsPage } from "./pages/jobs"
import { LintPage } from "./pages/lint"
import { LogsPage } from "./pages/logs"
import { MirrorPage } from "./pages/mirror"
import { SettingsLayout, AccountSection, ModelsSection, IngestSection, StorageSection, AccessSection, ApiStatsSection, IntegrationsSection, RulesSection, SpacesSection, UsersSection } from "./pages/settings"
import { SpaceSettingsPage } from "./pages/space-settings"
import { TimelinePage } from "./pages/timeline"
import { WikiReaderPage } from "./pages/wiki"
import { Root } from "./root"
import "./index.css"

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } })

function AppRouteError() {
  const error = useRouteError()
  const isNotFound = isRouteErrorResponse(error) && error.status === 404
  useDocumentTitle(isNotFound ? vocab.copy.notFoundTitle : vocab.copy.crashTitle)
  return <RouteError />
}

const router = createBrowserRouter([{
  element: <Root />, errorElement: <AppRouteError />, children: [
    { index: true, element: <DashboardPage /> },
    { path: "chat", element: <ChatPage /> },
    { path: "chat/:id", element: <ChatPage /> },
    { path: "jobs", element: <JobsPage /> },
    { path: "reviews", element: <Navigate to="/timeline" replace /> },
    { path: "reviews/:id", element: <Navigate to="/timeline" replace /> },
    { path: "timeline", element: <TimelinePage /> },
    { path: "logs", element: <LogsPage /> },
    { path: "settings", element: <SettingsLayout />, children: [
      { index: true, element: <Navigate to="models" replace /> },
      { path: "account", element: <AccountSection /> },
      { path: "models", element: <ModelsSection /> },
      { path: "harness", element: <Navigate to="/settings/models" replace /> },
      { path: "ingest", element: <IngestSection /> },
      { path: "storage", element: <StorageSection /> },
      { path: "spaces", element: <SpacesSection /> },
      { path: "users", element: <UsersSection /> },
      { path: "access", element: <AccessSection /> },
      { path: "api-stats", element: <ApiStatsSection /> },
      { path: "integrations", element: <IntegrationsSection /> },
      { path: "rules", element: <RulesSection /> },
    ] },
    { path: "help", element: <HelpLayout />, children: [
      { index: true, element: <Navigate to="start" replace /> },
      { path: ":section", element: <HelpSection /> },
    ] },
    { path: "wiki", element: <WikiReaderPage /> },
    { path: "wiki/graph", element: <GraphPage /> },
    { path: "wiki/folder/*", element: <WikiReaderPage /> },
    { path: "wiki/:id", element: <WikiReaderPage /> },
    { path: "lint", element: <LintPage /> },
    { path: "space/settings", element: <SpaceSettingsPage /> },
    { path: "mirror", element: <MirrorPage /> },
    { path: "mirror/item/:id", element: <MirrorPage /> },
    { path: "mirror/:category", element: <MirrorPage /> },
    { path: "archives", element: <ArchivesPage /> },
    { path: "archives/folder/*", element: <ArchivesPage /> },
    { path: "archives/:id", element: <ArchivesPage /> },
    { path: "*", element: <NotFound /> },
  ],
}])

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider><ConfirmProvider><TooltipProvider><AuthProvider><AppProvider>
        <RouterProvider router={router} />
        <Toaster position="bottom-right" />
      </AppProvider></AuthProvider></TooltipProvider></ConfirmProvider></ThemeProvider>
    </QueryClientProvider>
  </StrictMode>,
)
