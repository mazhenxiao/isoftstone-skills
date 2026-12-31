import {
  atom,
  Badge,
  Button,
  Callout,
  EmptyState,
  Heading,
  IconButton,
  List,
  ListItem,
  plugin,
  read,
  Row,
  set,
  Spinner,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import type { WikiState, WikiStatus } from './protocol'

const wikiState = atom<WikiState | null>(null)
const busy = atom<'generate' | null>(null)
const errorMessage = atom<string | null>(null)

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function statusLabel(status: WikiStatus): string {
  switch (status) {
    case 'missing':
      return 'Missing'
    case 'stale':
      return 'Stale'
    case 'generating':
      return 'Generating'
    default:
      return 'Ready'
  }
}

function statusTone(status: WikiStatus): 'neutral' | 'success' | 'warning' | 'accent' {
  switch (status) {
    case 'stale':
      return 'warning'
    case 'generating':
      return 'accent'
    case 'ready':
      return 'success'
    default:
      return 'neutral'
  }
}

function applyState(state: WikiState): void {
  set(wikiState, state)
}

async function refresh(): Promise<void> {
  try {
    const state = await plugin.request('wiki.state')
    applyState(state)
  } catch (error) {
    set(errorMessage, errorText(error))
  }
}

async function generate(): Promise<void> {
  set(errorMessage, null)
  set(busy, 'generate')
  try {
    const state = read(wikiState)
    const kind = state?.status === 'stale' ? 'stale' : 'full'
    const result = await plugin.request('wiki.generate', { kind })
    applyState(result.state)
  } catch (error) {
    set(errorMessage, errorText(error))
  } finally {
    set(busy, null)
  }
}

async function openPage(path: string): Promise<void> {
  set(errorMessage, null)
  try {
    await plugin.request('wiki.openPage', { path })
  } catch (error) {
    set(errorMessage, errorText(error))
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('wiki.state', (state) => applyState(state)))
  void refresh()
}

export default function Panel() {
  const state = read(wikiState)
  const working = read(busy)
  const error = read(errorMessage)

  if (!state) {
    return (
      <Stack gap="md">
        <Row justify="between" align="center">
          <Heading level={2}>Repo Wiki</Heading>
          <IconButton icon="refresh" label="Refresh" onPress={() => void refresh()} />
        </Row>
        <Stack gap="xs">
          <Spinner label="Loading Repo Wiki" />
          <Text muted size="sm">
            Loading Repo Wiki…
          </Text>
        </Stack>
      </Stack>
    )
  }

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <Heading level={2}>Repo Wiki</Heading>
          <Badge tone={statusTone(state.status)}>{statusLabel(state.status)}</Badge>
        </Row>
        <IconButton
          icon="refresh"
          label="Refresh Repo Wiki status"
          tooltip="Refresh"
          onPress={() => void refresh()}
        />
      </Row>

      {state.workspace ? (
        <Text muted size="xs" truncate>
          {state.workspace.name}
          {state.workspace.branch ? ` · ${state.workspace.branch}` : ''} · .qoder/repowiki/
          {state.language}
          {state.template ? ` · ${state.template}` : ''}
        </Text>
      ) : (
        <Text muted size="sm">
          Focus a workspace to see its Repo Wiki.
        </Text>
      )}

      {error ? (
        <Callout tone="danger" title="Repo Wiki error" icon="error">
          <Text size="xs">{error}</Text>
        </Callout>
      ) : null}

      {state.status === 'missing' ? (
        <EmptyState
          title="No Repo Wiki yet"
          description="Generate a Qoder-compatible wiki under .qoder/repowiki with the configured agent."
          icon="book"
        >
          <Button
            icon="play"
            disabled={working !== null || !state.workspace}
            onPress={() => void generate()}
          >
            Generate wiki
          </Button>
        </EmptyState>
      ) : null}

      {state.status === 'stale' ? (
        <Callout
          tone="warning"
          title={`${state.changedFiles.length} file${state.changedFiles.length === 1 ? '' : 's'} changed since last generation`}
          icon="warning"
        >
          <Stack gap="xs">
            {state.changedFiles.slice(0, 6).map((file) => (
              <Text key={file} size="xs" muted truncate>
                {file}
              </Text>
            ))}
            {state.changedFiles.length > 6 ? (
              <Text size="xs" muted>
                … and {state.changedFiles.length - 6} more
              </Text>
            ) : null}
            <Row gap="xs">
              <Button icon="refresh" disabled={working !== null} onPress={() => void generate()}>
                Regenerate stale pages
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}

      {state.status === 'generating' ? (
        <Callout tone="accent" title="Agent is generating the wiki" icon="bot">
          <Stack gap="xs">
            <Spinner label="Generating Repo Wiki" />
            <Text size="xs" muted>
              Terminal {state.generating?.terminalId ?? '-'} is writing .qoder/repowiki. The panel
              refreshes when it finishes.
            </Text>
          </Stack>
        </Callout>
      ) : null}

      {state.pages.length > 0 ? (
        <Stack gap="sm">
          <Row justify="between" align="center">
            <Text weight="semibold" size="sm">{`Pages (${state.pages.length})`}</Text>
            {state.status === 'ready' && state.workspace ? (
              <Button
                variant="ghost"
                size="xs"
                icon="refresh"
                disabled={working !== null}
                onPress={() => void generate()}
              >
                Regenerate
              </Button>
            ) : null}
          </Row>
          <List label="Wiki pages">
            {state.pages.map((pageMeta) => (
              <ListItem
                key={pageMeta.path}
                title={pageMeta.title}
                description={
                  pageMeta.edited ? `${pageMeta.path} · edited` : pageMeta.path
                }
                icon={pageMeta.edited ? 'edit' : 'file-text'}
                onPress={() => void openPage(pageMeta.path)}
              />
            ))}
          </List>
        </Stack>
      ) : null}
    </Stack>
  )
}
