import * as React from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  getAuthMe,
  loginWithCredential,
  loginWithPassword,
  logoutSession,
  registerAccount,
  setActiveSpaceId,
  setUnauthorizedHandler,
  setupInitialAdmin,
} from "@/lib/api"
import type { AuthMeResponse, AuthUserSummary, SpaceRole, SpaceSummary } from "@/types"

const SPACE_STORAGE_KEY = "llmwiki:active-space"

export interface AuthContextValue {
  me: AuthMeResponse | undefined
  user: AuthUserSummary | null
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
  loginWithPassword: (username: string, password: string) => Promise<AuthMeResponse>
  setupAdmin: (payload: {
    username: string
    password: string
    display_name?: string
    email?: string
    api_token?: string
  }) => Promise<AuthMeResponse>
  register: (payload: {
    username: string
    password: string
    display_name?: string
    email?: string
  }) => Promise<AuthMeResponse>
  refreshMe: () => Promise<void>
  logout: () => Promise<void>
}

const AuthContext = React.createContext<AuthContextValue | null>(null)

function readUrlSpaceId(): string {
  try {
    if (typeof window === "undefined") return ""
    return new URLSearchParams(window.location.search).get("space")?.trim() ?? ""
  } catch {
    return ""
  }
}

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
  const [selectedSpaceId, setSelectedSpaceId] = React.useState<string>(
    () => readUrlSpaceId() || readStoredSpaceId(),
  )

  const meQuery = useQuery({
    queryKey: ["auth-me"],
    queryFn: async () => {
      const result = await getAuthMe()
      if (result.authenticated) {
        const preferred = readUrlSpaceId() || readStoredSpaceId()
        const spaces = result.visible_spaces ?? []
        const resolved =
          (preferred && spaces.some((s) => s.id === preferred) ? preferred : "") ||
          (result.default_space_id && spaces.some((s) => s.id === result.default_space_id)
            ? result.default_space_id
            : "") ||
          spaces[0]?.id ||
          result.default_space_id ||
          "default"
        setActiveSpaceId(resolved)
      } else {
        setActiveSpaceId("")
      }
      return result
    },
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

  React.useLayoutEffect(() => {
    setActiveSpaceId(effectiveSpaceId)
  }, [effectiveSpaceId])

  React.useEffect(() => {
    setUnauthorizedHandler(() => {
      void queryClient.invalidateQueries({ queryKey: ["auth-me"] })
    })
    return () => setUnauthorizedHandler(null)
  }, [queryClient])

  const applyAuthResult = React.useCallback(
    async (result: AuthMeResponse): Promise<AuthMeResponse> => {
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

  const prevSpaceIdRef = React.useRef(effectiveSpaceId)
  React.useEffect(() => {
    const prevSpaceId = prevSpaceIdRef.current
    prevSpaceIdRef.current = effectiveSpaceId
    if (!prevSpaceId || !effectiveSpaceId || prevSpaceId === effectiveSpaceId) return
    void queryClient.invalidateQueries({
      predicate: (q) => q.queryKey[0] !== "auth-me",
    })
  }, [effectiveSpaceId, queryClient])

  const switchSpace = React.useCallback(
    (nextSpaceId: string) => {
      if (!nextSpaceId || nextSpaceId === effectiveSpaceId) return
      setActiveSpaceId(nextSpaceId)
      setSelectedSpaceId(nextSpaceId)
      writeStoredSpaceId(nextSpaceId)
      // Cancel in-flight old-space queries immediately; active new-space queries are invalidated
      // post-commit so unmounting detail routes never refetch old IDs against the new space.
      void queryClient.cancelQueries({
        predicate: (q) => q.queryKey[0] !== "auth-me",
      })
    },
    [effectiveSpaceId, queryClient],
  )

  const login = React.useCallback(
    async (credential: string): Promise<AuthMeResponse> => applyAuthResult(await loginWithCredential(credential)),
    [applyAuthResult],
  )

  const loginPassword = React.useCallback(
    async (username: string, password: string): Promise<AuthMeResponse> =>
      applyAuthResult(await loginWithPassword(username, password)),
    [applyAuthResult],
  )

  const setupAdmin = React.useCallback(
    async (payload: {
      username: string
      password: string
      display_name?: string
      email?: string
      api_token?: string
    }): Promise<AuthMeResponse> => applyAuthResult(await setupInitialAdmin(payload)),
    [applyAuthResult],
  )

  const register = React.useCallback(
    async (payload: {
      username: string
      password: string
      display_name?: string
      email?: string
    }): Promise<AuthMeResponse> => applyAuthResult(await registerAccount(payload)),
    [applyAuthResult],
  )

  const refreshMe = React.useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ["auth-me"] })
  }, [queryClient])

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
      user: me?.user ?? null,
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
      loginWithPassword: loginPassword,
      setupAdmin,
      register,
      refreshMe,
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
      loginPassword,
      setupAdmin,
      register,
      refreshMe,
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
