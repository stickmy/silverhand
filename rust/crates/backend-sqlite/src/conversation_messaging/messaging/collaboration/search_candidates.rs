use silverhand_backend_core::foundation::name_canonicalization::exceptional_search_scalars;
use sqlx::{Sqlite, Transaction};
use std::collections::BTreeSet;

// The hex encoding gives short UTF-8 queries (including one CJK character) enough
// bytes for a trigram. detail=none stores document membership, never positions.
// Cap both the posting-list transfer and the number of terms in an FTS expression.
const MAX_CANDIDATES: usize = 2048;

fn grams(literal: &str) -> Option<String> {
    use std::fmt::Write;
    let mut hex = String::with_capacity(literal.len() * 2);
    for byte in literal.bytes() {
        write!(hex, "{:02X}", byte.to_ascii_lowercase()).expect("writing a String cannot fail");
    }
    if hex.len() < 3 {
        return None;
    }
    let stride = (hex.len() - 2).div_ceil(12);
    let terms: BTreeSet<_> = (0..hex.len() - 2)
        .step_by(stride)
        .map(|i| &hex[i..i + 3])
        .collect();
    Some(terms.into_iter().collect::<Vec<_>>().join(" AND "))
}

/// This is only a candidate filter. SQLite LIKE or the pinned full Unicode
/// fold still decides every hit. Common grams fall back to the scoped scan.
pub(super) async fn candidate_ids(
    tx: &mut Transaction<'_, Sqlite>,
    needle: &str,
    full_fold: bool,
) -> Result<Option<String>, sqlx::Error> {
    // SQLite LIKE treats NUL as a terminator. Leave such inputs to its exact predicate.
    if needle.contains('\0') {
        return Ok(None);
    }
    let Some(main) = grams(needle) else {
        return Ok(None);
    };
    let mut alternatives = vec![format!("({main})")];
    if full_fold {
        for scalar in exceptional_search_scalars(needle) {
            if alternatives.len() >= 32 {
                return Ok(None);
            }
            let term = grams(scalar.encode_utf8(&mut [0; 4])).expect("non-ASCII UTF-8 scalar");
            alternatives.push(format!("({term})"));
        }
    }
    let ids = sqlx::query_scalar::<_, String>(
        "SELECT k.message_id FROM message_search_grams(?) g CROSS JOIN message_search_keys k \
         ON k.docid=g.rowid LIMIT ?",
    )
    .bind(alternatives.join(" OR "))
    .bind((MAX_CANDIDATES + 1) as i64)
    .fetch_all(&mut **tx)
    .await?;
    Ok((ids.len() <= MAX_CANDIDATES).then(|| serde_json::json!(ids).to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use silverhand_backend_core::foundation::name_canonicalization::fold_case_only;
    use sqlx::{Connection, Executor, SqliteConnection};

    #[tokio::test]
    async fn candidates_survive_edits_rollback_and_rowid_changes() {
        let mut db = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        db.execute(sqlx::raw_sql(include_str!(
            "../../../../../../../rust/test-fixtures/migration-baseline/schema-current.sql"
        )))
        .await
        .unwrap();
        db.execute("PRAGMA foreign_keys=OFF").await.unwrap();
        for (id, content) in [("hole", "throwaway"), ("keep", "Straße部署_%")] {
            sqlx::query("INSERT INTO messages(id,conversation_id,from_kind,seq,created_at,content) VALUES(?,'c','system',?,1,?)")
                .bind(id).bind(if id=="keep" { 2 } else { 1 }).bind(content).execute(&mut db).await.unwrap();
        }
        db.execute("DELETE FROM messages WHERE id='hole'")
            .await
            .unwrap();
        db.execute("VACUUM").await.unwrap();
        for (query, fold) in [
            ("STRASSE", true),
            ("SSE", true),
            ("部署", false),
            ("_%", false),
        ] {
            let mut tx = db.begin().await.unwrap();
            let text = if fold {
                fold_case_only(query)
            } else {
                query.to_owned()
            };
            assert_eq!(
                candidate_ids(&mut tx, &text, fold).await.unwrap().unwrap(),
                r#"["keep"]"#
            );
        }
        let mut tx = db.begin().await.unwrap();
        sqlx::query("UPDATE messages SET content='newtest' WHERE id='keep'")
            .execute(&mut *tx)
            .await
            .unwrap();
        assert_eq!(
            candidate_ids(&mut tx, "部署", false)
                .await
                .unwrap()
                .unwrap(),
            "[]"
        );
        assert_eq!(
            candidate_ids(&mut tx, "newtest", false)
                .await
                .unwrap()
                .unwrap(),
            r#"["keep"]"#
        );
        tx.rollback().await.unwrap();
        let mut tx = db.begin().await.unwrap();
        assert_eq!(
            candidate_ids(&mut tx, "部署", false)
                .await
                .unwrap()
                .unwrap(),
            r#"["keep"]"#
        );
        sqlx::query("DELETE FROM messages WHERE id='keep'")
            .execute(&mut *tx)
            .await
            .unwrap();
        assert_eq!(
            candidate_ids(&mut tx, "部署", false)
                .await
                .unwrap()
                .unwrap(),
            "[]"
        );
    }
}
