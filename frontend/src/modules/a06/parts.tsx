import { Icon } from '../../app/shell/icons'
import { Status } from '../../shared/ui/Status'
import { assetDownloadUrl, type Asset } from './api'
import { ASSET_STATE_KIND, ASSET_STATE_LABEL, KIND_LABEL, assetTitle } from './util'

export function AssetStateBadge({ state }: { state: Asset['state'] }) {
  return <Status kind={ASSET_STATE_KIND[state]}>{ASSET_STATE_LABEL[state]}</Status>
}

/** Grid preview: images load through the plain download path (15.4), files show a text tile. */
export function AssetThumb({ asset }: { asset: Asset }) {
  if (asset.kind === 'IMAGE') {
    return (
      <div className="a06-thumb">
        <img src={assetDownloadUrl(asset.id)} alt={assetTitle(asset)} loading="lazy" />
      </div>
    )
  }
  const ext = asset.file_name.includes('.') ? asset.file_name.split('.').pop()?.toUpperCase() : KIND_LABEL.FILE
  return (
    <div className="a06-thumb" aria-hidden="true">
      <Icon name="posts" />
      {ext}
    </div>
  )
}
