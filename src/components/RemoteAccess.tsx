import { Laptop } from 'lucide-react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { Button, OwnAccessSettings } from '@nebula/runtime-ui'
import { cloudName, type Remote } from '../runtime/remote'

/** Settings, Remote controls, while on another machine: this app's own access to it. */
export function RemoteAccess({ item, onRemove }: { item: Remote; onRemove: () => Promise<void> }) {
  const cloud = item.address === cloudName
  const way = cloud ? 'It is logged into your account' : item.address.startsWith('https://') ? 'It uses an access token' : 'It connects over SSH'
  return <OwnAccessSettings machine={item.name} icon={<Laptop size={15} aria-hidden="true" />} label="This app"
    access={`Full access. ${way}.`}
    removal={cloud ? 'It logs out of Nubols Cloud. To use it again, log in again.' : `It disconnects from ${item.name}, which stays in Machines.`}
    onRemove={onRemove}
    others={cloud ? 'Add or remove them on nubols.com/app, in Settings → Remote controls.' : `Add, change or remove them on ${item.name} itself, in Settings → Remote controls.`}
    action={cloud ? <Button size="small" variant="secondary" onClick={() => { void openUrl('https://nubols.com/app').catch(() => { /* the row says where */ }) }}>Open</Button> : undefined} />
}
