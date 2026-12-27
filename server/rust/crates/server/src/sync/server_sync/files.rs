//! The file stage is identical while the screens are busy and while they
//! exchange entities. Only a complete listing with no outstanding transfers
//! can mark a pair settled. An observed *later* version is never evidence
//! that a file added midway through a transfer was included in that transfer.
use super::*;

fn blob_part(version: &str) -> Option<&str> {
    let tail = version.rsplit_once('|')?.1;
    let files = tail.split_once(':')?.1;
    (!files.is_empty()).then_some(files)
}

#[derive(Debug)]
pub(super) struct Versions {
    pub here: String,
    pub there: String,
}

impl Versions {
    pub fn all(&self) -> String {
        format!("{}|{}", self.here, self.there)
    }

    pub fn key(&self) -> String {
        Self::file_key(&self.here, &self.there)
    }

    fn file_key(here: &str, there: &str) -> String {
        match (blob_part(here), blob_part(there)) {
            (Some(l), Some(r)) => format!("blob:{l}|{r}"),
            _ => format!("{here}|{there}"),
        }
    }

    pub fn covers(&self, here: &str, there: &str) -> bool {
        self.key() == Self::file_key(here, there)
    }
}

struct LocalFiles {
    sync: Arc<Sync>,
    store: LocalBlobs,
    peer: String,
    token: String,
}

impl BlobSide for LocalFiles {
    async fn list(&self) -> Result<blobs::Listing, SyncError> {
        self.store.list().await
    }

    async fn read(&self, kind: Kind, names: Vec<String>) -> Result<Payload, SyncError> {
        self.store.read(kind, names).await
    }

    async fn write(&self, kind: Kind, items: Payload) -> Result<u64, SyncError> {
        let ticket = self.sync.track(&self.peer, activity::Flow::Receive, activity::Batch::files(&[(kind, &items)]), false);
        let (store, peer, token) = (self.store.clone(), self.peer.clone(), self.token.clone());
        let n = self.sync
            .blocking(move |s| {
                if !s.writes_allowed() || s.get_peers().get(&peer).get("token").as_str() != Some(&token) {
                    return Err(SyncError::coded("Sync paused before file write", "SYNC_PAUSED"));
                }
                store.write_sync(kind, items).map_err(SyncError::new)
            })
            .await?;
        ticket.files(n);
        Ok(n)
    }
}

impl Sync {
    pub(super) async fn exchange_files(
        &self,
        id: &str,
        remote: &Remote,
        mut versions: Versions,
    ) -> Result<(blobs::Counts, Versions), SyncError> {
        let mut total = blobs::Counts::default();
        if self.vol.lock_or_recover().files_settled.get(id) == Some(&versions.key()) {
            return Ok((total, versions));
        }
        let local = LocalFiles { sync: self.me(), store: local_blobs(self), peer: id.to_owned(), token: remote.token.clone() };
        let progress = |p: blobs::Progress| self.set_progress(id, "files", p.bytes as f64, p.total_bytes as f64, Some((p.files, p.total_files)));
        progress(blobs::Progress::default());
        // One initial union, one opportunity to catch a concurrent upload,
        // and a verification pass. Continuous activity is retried later.
        for _ in 0..3 {
            if !self.blocking(|s| s.writes_allowed()).await {
                return Err(SyncError::coded("Sync paused during file transfer", "SYNC_PAUSED"));
            }
            let counts = blobs::sync_blobs(&local, remote, &progress).await?;
            total.pulled += counts.pulled;
            total.pushed += counts.pushed;
            if !counts.incomplete && counts.pulled == 0 && counts.pushed == 0 {
                self.vol.lock_or_recover().files_settled.insert(id.to_owned(), versions.key());
                return Ok((total, versions));
            }
            let (here, peer) = tokio::join!(self.blocking(|s| s.sync_version()), remote.version(PROBE_TIMEOUT));
            let peer = peer?;
            if peer.paused {
                return Err(SyncError::coded("Peer paused during file transfer", "SYNC_PAUSED"));
            }
            versions = Versions { here, there: crate::jsjson::to_js_string(&peer.version) };
        }
        let mut vol = self.vol.lock_or_recover();
        vol.files_settled.remove(id);
        vol.settled.remove(id);
        Err(SyncError::coded("File transfer incomplete; retry sync", "SYNC_FILES_INCOMPLETE"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coverage_ignores_document_changes_but_never_a_new_file_revision() {
        let seen = Versions { here: "a|plugins|0:r1.123".into(), there: "b|plugins|0:r1.456".into() };
        assert!(seen.covers("a2|plugins|1:r1.123", "b|new|0:r1.456"));
        assert!(!seen.covers("a|plugins|0:r1.123", "b|plugins|0:r1.457"));
        assert!(!seen.covers("a|plugins|0:r1.124", "b|plugins|0:r1.456"));
        let legacy = Versions { here: "v1".into(), there: "v2".into() };
        assert!(!legacy.covers("v1", "v3"));
    }
}
