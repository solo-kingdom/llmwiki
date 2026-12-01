import * as React from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  getAuthMe,
  loginWithCredential,
  logoutSession,
  setActiveSpaceId,
  setUnauthorizedHandler,
} from "@/lib/api"
import type { AuthMeResponse, SpaceRole, SpaceSummary } from "@/types"

const SPACE_STORAGE_KEY = "llmwiki:active-space"

export interface AuthContextValue {
  me: AuthMeResponse | undefined
  isLoading: boolean
  authRequired: boolean
  authenticated: boolean
  isGlobalAdmin: boolean
  allowPromote: boolean
  visibleSpaces: SpaceSummary[]
  activeSpaceId: string
  activeSpace: SpaceSummary | undefined
  activeSpaceRole: SpaceRole | null
  switchSpace: (spaceId: string) => void
  login: (credential: string) => Promise<AuthMeResponse>
  logout: () => Promise<void>
}

const AuthContext = React.createContext<AuthContextValue | null>(null)

function readStoredSpaceId(): string {
  try {
    return window.localStorage.getItem(SPACE_STORAGE_KEY) ?? ""
  } catch {
    return ""
  }
}

function writeStoredSpaceId(spaceId: string): void {
  try {
    if (spaceId) window.localStorage.setItem(SPACE_STORAGE_KEY, spaceId)
    else window.localStorage.removeItem(SPACE_STORAGE_KEY)
  } catch {
    // ignore storage errors
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient()
  const [selectedSpaceId, setSelectedSpaceId] = React.useState<string>(() => readStoredSpaceId())

  const meQuery = useQuery({
    queryKey: ["auth-me"],
    queryFn: getAuthMe,
    retry: false,
    staleTime: 60_000,
  })

  const me = meQuery.data
  const authenticated = Boolean(me?.authenticated)
  const authRequired = Boolean(me?.auth_required)
  const visibleSpaces = React.useMemo(() => me?.visible_spaces ?? [], [me])
  const defaultSpaceId = me?.default_space_id

  const effectiveSpaceId = React.useMemo(() => {
    if (!authenticated) return ""
    if (selectedSpaceId && visibleSpaces.some((s) => s.id === selectedSpaceId)) {
      return selectedSpaceId
    }
    if (defaultSpaceId && visibleSpaces.some((s) => s.id === defaultSpaceId)) {
      return defaultSpaceId
    }
    return visibleSpaces[0]?.id ?? defaultSpaceId ?? "default"
  }, [authenticated, selectedSpaceId, visibleSpaces, defaultSpaceId])

  // Keep the module-level API header in sync during render so child queries see the right space immediately.
  setActiveSpaceId(effectiveSpaceId)

  React.useEffect(() => {
    setUnauthorizedHandler(() => {
      void queryClient.invalidateQueries({ queryKey: ["auth-me"] })
    })
    return () => setUnauthorizedHandler(null)
  }, [queryClient])

  const switchSpace = React.useCallback(
    (nextSpaceId: string) => {
      if (!nextSpaceId || nextSpaceId === effectiveSpaceId) return
      setActiveSpaceId(nextSpaceId)
      setSelectedSpaceId(nextSpaceId)
      writeStoredSpaceId(nextSpaceId)
      void queryClient.invalidateQueries({
        predicate: (q) => q.queryKey[0] !== "auth-me",
      })
    },
    [effectiveSpaceId, queryClient],
  )

  const login = React.useCallback(
    async (credential: string): Promise<AuthMeResponse> => {
      const result = await loginWithCredential(credential)
      const nextSpace = result.default_space_id || result.visible_spaces?.[0]?.id || "default"
      setActiveSpaceId(nextSpace)
      setSelectedSpaceId(nextSpace)
      writeStoredSpaceId(nextSpace)
      queryClient.setQueryData(["auth-me"], result)
      await queryClient.invalidateQueries({
        predicate: (q) => q.queryKey[0] !== "auth-me",
      })
      return result
    },
    [queryClient],
  )

  const logout = React.useCallback(async () => {
    await logoutSession().catch(() => undefined)
    setActiveSpaceId("")
    setSelectedSpaceId("")
    writeStoredSpaceId("")
    queryClient.removeQueries({
      predicate: (q) => q.queryKey[0] !== "auth-me",
    })
    await queryClient.invalidateQueries({ queryKey: ["auth-me"] })
  }, [queryClient])

  const activeSpace = React.useMemo(
    () => visibleSpaces.find((s) => s.id === effectiveSpaceId),
    [visibleSpaces, effectiveSpaceId],
  )

  const activeSpaceRole: SpaceRole | null = React.useMemo(() => {
    if (!authenticated) return null
    if (me?.is_global_admin) return "admin"
    return me?.role_by_space?.[effectiveSpaceId] ?? activeSpace?.role ?? null
  }, [authenticated, me?.is_global_admin, me?.role_by_space, effectiveSpaceId, activeSpace?.role])

  const value = React.useMemo<AuthContextValue>(
    () => ({
      me,
      isLoading: meQuery.isLoading,
      authRequired,
      authenticated,
      isGlobalAdmin: Boolean(me?.is_global_admin),
      allowPromote: Boolean(me?.allow_promote),
      visibleSpaces,
      activeSpaceId: effectiveSpaceId,
      activeSpace,
      activeSpaceRole,
      switchSpace,
      login,
      logout,
    }),
    [
      me,
      meQuery.isLoading,
      authRequired,
      authenticated,
      visibleSpaces,
      effectiveSpaceId,
      activeSpace,
      activeSpaceRole,
      switchSpace,
      login,
      logout,
    ],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const value = React.useContext(AuthContext)
  if (!value) throw new Error("useAuth must be used inside AuthProvider")
  return value
}
