//! Independent backend ownership constraints retained after the migration map retired.
//! These are architecture guards, not a module-by-module migration inventory.

use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
};

fn rust_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .expect("rust workspace root")
}

fn read(path: &Path) -> String {
    fs::read_to_string(path).unwrap_or_else(|error| panic!("read {}: {error}", path.display()))
}

/// Top-level `mod NAME;` declarations of a source file, read through a real parser so a
/// `#[cfg(test)]`-gated declaration still counts (it is still a declared module) and a
/// commented-out or string-embedded `mod` never does.
fn module_declarations(source: &str) -> Vec<(String, bool)> {
    let parsed = syn::parse_file(source).expect("a parseable Rust source file");
    let mut mods = Vec::new();
    for item in &parsed.items {
        if let syn::Item::Mod(item) = item {
            // An inline `mod foo { .. }` is not a crate-root file/dir declaration; only a
            // `mod foo;` (no content) names an external module the map must classify.
            if item.content.is_none() {
                let cfg_test = item.attrs.iter().any(is_cfg_test);
                mods.push((item.ident.to_string(), cfg_test));
            }
        }
    }
    mods
}

fn is_cfg_test(attr: &syn::Attribute) -> bool {
    if !attr.path().is_ident("cfg") {
        return false;
    }
    let mut found = false;
    let _ = attr.parse_nested_meta(|meta| {
        if meta.path.is_ident("test") {
            found = true;
        }
        Ok(())
    });
    found
}

fn item_attrs(item: &syn::Item) -> &[syn::Attribute] {
    match item {
        syn::Item::Const(item) => &item.attrs,
        syn::Item::Enum(item) => &item.attrs,
        syn::Item::ExternCrate(item) => &item.attrs,
        syn::Item::Fn(item) => &item.attrs,
        syn::Item::ForeignMod(item) => &item.attrs,
        syn::Item::Impl(item) => &item.attrs,
        syn::Item::Macro(item) => &item.attrs,
        syn::Item::Mod(item) => &item.attrs,
        syn::Item::Static(item) => &item.attrs,
        syn::Item::Struct(item) => &item.attrs,
        syn::Item::Trait(item) => &item.attrs,
        syn::Item::TraitAlias(item) => &item.attrs,
        syn::Item::Type(item) => &item.attrs,
        syn::Item::Union(item) => &item.attrs,
        syn::Item::Use(item) => &item.attrs,
        _ => &[],
    }
}

fn workspace_crates() -> Vec<String> {
    let manifest = read(&rust_root().join("Cargo.toml"));
    let members = workspace_members(&manifest);
    let mut from_manifest: Vec<String> = members
        .iter()
        .filter_map(|m| m.strip_prefix("crates/").map(|c| c.to_owned()))
        .collect();
    from_manifest.sort();
    from_manifest.dedup();

    // Filesystem authority: every crates/<name> directory that carries a Cargo.toml.
    let mut from_disk: Vec<String> = Vec::new();
    if let Ok(entries) = fs::read_dir(rust_root().join("crates")) {
        for e in entries.flatten() {
            if e.path().join("Cargo.toml").exists()
                && let Some(name) = e.file_name().to_str()
            {
                from_disk.push(name.to_owned());
            }
        }
    }
    from_disk.sort();
    from_disk.dedup();

    assert_eq!(
        from_manifest,
        from_disk,
        "workspace members drift from on-disk crates: manifest-only={:?} disk-only={:?}",
        from_manifest
            .iter()
            .filter(|c| !from_disk.contains(c))
            .collect::<Vec<_>>(),
        from_disk
            .iter()
            .filter(|c| !from_manifest.contains(c))
            .collect::<Vec<_>>(),
    );
    assert!(
        from_manifest.len() >= 5,
        "workspace scan found only {} crates",
        from_manifest.len()
    );
    from_manifest
}

/// Parse `[workspace].members` from the manifest with a real TOML parser (no hand-written
/// line/bracket/comment dialect), so `members_backup`, a `#` inside a string, a glob, or any
/// formatting variation cannot mislead the scan.
fn workspace_members(manifest: &str) -> Vec<String> {
    let doc: toml::Value = manifest.parse().expect("Cargo.toml is valid TOML");
    let members = doc
        .get("workspace")
        .and_then(|w| w.get("members"))
        .and_then(|m| m.as_array())
        .expect("[workspace].members array");
    members
        .iter()
        .map(|v| v.as_str().expect("workspace member string").to_owned())
        .collect()
}

#[test]
fn workspace_members_cover_the_on_disk_crates() {
    workspace_crates();
}

#[test]
fn internal_profile_wire_stays_distinct_from_management_wire() {
    let root = rust_root().join("crates/backend-server/src");
    let identity_children: BTreeSet<String> =
        module_declarations(&read(&root.join("identity_access/mod.rs")))
            .into_iter()
            .map(|(name, _)| name)
            .collect();
    assert!(identity_children.contains("agent_wire"));
    assert!(identity_children.contains("agent_profile_wire"));
    assert!(!identity_children.contains("wire"));
}

#[test]
fn local_runtime_catalogue_has_no_remote_coordinate_or_control_plane_detector() {
    use syn::visit::Visit as _;
    let root = rust_root().join("crates/backend-server/src");
    // The coordinate-free local detector face must never import the remote host-control
    // catalogue or a raw host/daemon coordinate. Walk every non-test top-level item, including
    // any production item placed after the test module.
    #[derive(Default)]
    struct LocalCatalogueFacts {
        forbidden: BTreeSet<String>,
    }
    impl<'ast> syn::visit::Visit<'ast> for LocalCatalogueFacts {
        fn visit_path(&mut self, path: &'ast syn::Path) {
            let segments: Vec<String> = path
                .segments
                .iter()
                .map(|segment| segment.ident.to_string())
                .collect();
            if segments
                .windows(2)
                .any(|pair| pair == ["host_runtime", "host_control"])
                || segments.iter().any(|segment| {
                    matches!(
                        segment.as_str(),
                        "ComputerId" | "DaemonInstanceId" | "HostId"
                    )
                })
            {
                self.forbidden.insert(segments.join("::"));
            }
            syn::visit::visit_path(self, path);
        }
    }
    let catalogue = syn::parse_file(&read(&root.join("host_runtime/local_runtime_catalog.rs")))
        .expect("local runtime catalogue parses");
    let mut facts = LocalCatalogueFacts::default();
    for item in &catalogue.items {
        if !item_attrs(item).iter().any(is_cfg_test) {
            facts.visit_item(item);
        }
    }
    assert_eq!(facts.forbidden, BTreeSet::new());
    let control_plane_factory = catalogue
        .items
        .iter()
        .find_map(|item| match item {
            syn::Item::Fn(function) if function.sig.ident == "control_plane_router" => {
                Some(function)
            }
            _ => None,
        })
        .expect("control_plane_router function");
    assert!(
        control_plane_factory.sig.inputs.is_empty(),
        "the control-plane refusal must have no detector/coordinate dependency"
    );
}

#[test]
fn sqlite_host_agent_ports_share_one_store_authority() {
    let source = rust_root().join("crates/backend-sqlite/src");
    assert!(
        !source.join("host_agent.rs").exists() && !source.join("host_agent").exists(),
        "the split umbrella must be deleted, not retained as a facade"
    );

    let store = source.join("foundation/host_agent_store/mod.rs");
    let store_children: BTreeSet<String> = module_declarations(&read(&store))
        .into_iter()
        .map(|(name, _)| name)
        .collect();
    assert_eq!(
        store_children,
        BTreeSet::from(["decode".to_owned()]),
        "the settled store unit has exactly one internal decode child"
    );
    assert!(
        source
            .join("foundation/host_agent_store/decode.rs")
            .exists()
    );

    fn collect_rs(directory: &Path, out: &mut Vec<PathBuf>) {
        for entry in fs::read_dir(directory).expect("read sqlite source directory") {
            let path = entry.expect("source entry").path();
            if path.is_dir() {
                collect_rs(&path, out);
            } else if path.extension().and_then(|value| value.to_str()) == Some("rs") {
                out.push(path);
            }
        }
    }
    let mut sources = Vec::new();
    collect_rs(&source, &mut sources);
    let bodies: Vec<(PathBuf, String)> = sources
        .into_iter()
        .map(|path| {
            let body = read(&path);
            (path, body)
        })
        .collect();
    let containing = |needle: &str| -> Vec<PathBuf> {
        bodies
            .iter()
            .filter(|(_, body)| body.contains(needle))
            .map(|(path, _)| path.clone())
            .collect()
    };
    assert_eq!(
        containing("pub struct SqliteHostAgentStore"),
        vec![store.clone()],
        "the store/pool authority must have one definition"
    );
    assert_eq!(
        containing("impl AgentTeardownReadPort for SqliteHostAgentStore"),
        vec![source.join("application_orchestration/agent_teardown/facts.rs")],
        "application teardown facts own only the application read port"
    );
    assert_eq!(
        containing("impl AgentBulkStopReadPort for SqliteHostAgentStore"),
        vec![source.join("host_runtime/agent_bulk_stop_read.rs")],
        "C2 owns the bulk-stop read port"
    );
    assert_eq!(
        containing("impl AgentProfileMcpPlacementRead for SqliteHostAgentStore"),
        vec![source.join("identity_access/agent_profile_mcp_placement_read.rs")],
        "C1 owns the profile-MCP placement port"
    );
    for runtime in [
        "host_runtime/agent_bulk_stop_read.rs",
        "host_runtime/runtime_switch.rs",
        "host_runtime/runtime_transition.rs",
    ] {
        assert!(
            !read(&source.join(runtime)).contains("crate::application_orchestration"),
            "runtime adapter {runtime} must not depend on the application adapter"
        );
    }
}

#[test]
fn root_compatibility_facades_are_forbidden() {
    let server_src = rust_root().join("crates/backend-server/src");
    let declarations: BTreeSet<String> = module_declarations(&read(&server_src.join("lib.rs")))
        .into_iter()
        .map(|(module, _)| module)
        .collect();
    for module in [
        "agent_materialize",
        "agent_profile_mcp_data_plane",
        "daemon_delivery",
        "runtime_control",
        "scope_runtime_stop",
    ] {
        assert!(
            !server_src.join(format!("{module}.rs")).exists() && !server_src.join(module).exists(),
            "backend-server::{module}: old root facade source returned"
        );
        assert!(
            !declarations.contains(module),
            "backend-server::{module}: old root facade declaration returned"
        );
    }
}

fn collect_non_test_rs_files(directory: &Path, out: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(directory).expect("read source directory") {
        let path = entry.expect("source entry").path();
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        if path.is_dir() {
            if name == "tests" {
                continue;
            }
            collect_non_test_rs_files(&path, out);
        } else if path.extension().and_then(|value| value.to_str()) == Some("rs")
            && name != "tests.rs"
            && !name.ends_with("_tests.rs")
        {
            out.push(path);
        }
    }
}

fn visit_non_test_source<'ast, V: syn::visit::Visit<'ast>>(
    parsed: &'ast Result<syn::File, syn::Expr>,
    visitor: &mut V,
) {
    match parsed {
        Ok(file) => visit_non_test_items(file, visitor),
        Err(expr) => visitor.visit_expr(expr),
    }
}

fn parse_rs_file_or_include_expr(source: &str, path: &Path) -> Result<syn::File, syn::Expr> {
    if let Ok(file) = syn::parse_file(source) {
        return Ok(file);
    }
    syn::parse_str::<syn::Expr>(source)
        .map(Err)
        .unwrap_or_else(|error| panic!("parse {}: {error}", path.display()))
}

fn visit_non_test_items<'ast, V: syn::visit::Visit<'ast>>(file: &'ast syn::File, visitor: &mut V) {
    for item in &file.items {
        if item_attrs(item).iter().any(is_cfg_test) {
            continue;
        }
        if let syn::Item::Mod(item_mod) = item
            && let Some((_, inner_items)) = &item_mod.content
        {
            for inner in inner_items {
                if !item_attrs(inner).iter().any(is_cfg_test) {
                    visitor.visit_item(inner);
                }
            }
            continue;
        }
        visitor.visit_item(item);
    }
}

#[test]
fn sqlite_adapter_uses_owned_transactions_and_has_no_network_or_process_io() {
    let sqlite_src = rust_root().join("crates/backend-sqlite/src");
    let mut files = Vec::new();
    collect_non_test_rs_files(&sqlite_src, &mut files);
    files.sort();

    #[derive(Default)]
    struct SqliteBoundaryVisitor {
        forbidden_paths: BTreeSet<String>,
        manual_tx_calls: Vec<String>,
    }

    impl<'ast> syn::visit::Visit<'ast> for SqliteBoundaryVisitor {
        fn visit_path(&mut self, path: &'ast syn::Path) {
            let segments: Vec<String> = path
                .segments
                .iter()
                .map(|seg| seg.ident.to_string())
                .collect();
            if segments.windows(2).any(|pair| {
                pair == ["tokio", "net"]
                    || pair == ["tokio", "process"]
                    || pair == ["std", "process"]
            }) {
                self.forbidden_paths.insert(segments.join("::"));
            }
            syn::visit::visit_path(self, path);
        }

        fn visit_expr_method_call(&mut self, node: &'ast syn::ExprMethodCall) {
            if node.method == "execute"
                && let Some(first_arg) = node.args.first()
            {
                let rendered = match first_arg {
                    syn::Expr::Lit(syn::ExprLit {
                        lit: syn::Lit::Str(lit),
                        ..
                    }) => Some(lit.value()),
                    syn::Expr::Path(expr_path) => expr_path
                        .path
                        .segments
                        .last()
                        .map(|seg| seg.ident.to_string()),
                    _ => None,
                };
                if let Some(token) = rendered {
                    let upper = token.trim().to_ascii_uppercase();
                    let is_manual_root_tx = token == "ROOT_WRITE_BEGIN"
                        || upper == "BEGIN"
                        || upper.starts_with("BEGIN ")
                        || upper == "COMMIT"
                        || upper == "ROLLBACK";
                    if is_manual_root_tx {
                        self.manual_tx_calls.push(token);
                    }
                }
            }
            syn::visit::visit_expr_method_call(self, node);
        }
    }

    let dedicated_conn_allowlist: BTreeSet<&str> = BTreeSet::from([
        "foundation/database_startup.rs",
        "foundation/write_probe.rs",
    ]);

    let mut io_violations = Vec::new();
    let mut manual_tx_violations = Vec::new();

    for path in files {
        let rel = path
            .strip_prefix(&sqlite_src)
            .expect("sqlite relative path")
            .to_string_lossy()
            .replace('\\', "/");
        let parsed = syn::parse_file(&read(&path)).expect("parse sqlite source");
        let mut visitor = SqliteBoundaryVisitor::default();
        visit_non_test_items(&parsed, &mut visitor);

        for forbidden in visitor.forbidden_paths {
            io_violations.push(format!("{rel}: {forbidden}"));
        }
        if !dedicated_conn_allowlist.contains(rel.as_str()) {
            for call in visitor.manual_tx_calls {
                manual_tx_violations.push(format!("{rel}: .execute({call})"));
            }
        }
    }

    assert_eq!(
        io_violations,
        Vec::<String>::new(),
        "backend-sqlite must never perform network or subprocess I/O"
    );
    assert_eq!(
        manual_tx_violations,
        Vec::<String>::new(),
        "pooled SQLite adapters must use drop-safe sqlx::Transaction (begin / begin_with), never manual .execute(BEGIN/COMMIT)"
    );
}

#[test]
fn server_crates_never_spawn_subprocesses_outside_runtime_detector() {
    #[derive(Default)]
    struct SubprocessVisitor {
        hits: BTreeSet<String>,
    }

    impl<'ast> syn::visit::Visit<'ast> for SubprocessVisitor {
        fn visit_path(&mut self, path: &'ast syn::Path) {
            let segments: Vec<String> = path
                .segments
                .iter()
                .map(|seg| seg.ident.to_string())
                .collect();
            if segments
                .windows(2)
                .any(|pair| pair == ["process", "Command"])
            {
                self.hits.insert(segments.join("::"));
            }
            syn::visit::visit_path(self, path);
        }
    }

    let mut violations = Vec::new();
    for crate_name in workspace_crates() {
        let src_dir = rust_root().join("crates").join(&crate_name).join("src");
        let mut files = Vec::new();
        collect_non_test_rs_files(&src_dir, &mut files);
        for path in files {
            let rel = path
                .strip_prefix(&rust_root())
                .expect("workspace relative")
                .to_string_lossy()
                .replace('\\', "/");
            if rel.starts_with("crates/backend-filesystem/src/host_runtime/runtime_detection/") {
                continue;
            }
            let parsed = parse_rs_file_or_include_expr(&read(&path), &path);
            let mut visitor = SubprocessVisitor::default();
            visit_non_test_source(&parsed, &mut visitor);
            for hit in visitor.hits {
                violations.push(format!("{rel}: {hit}"));
            }
        }
    }
    violations.sort();
    assert_eq!(
        violations,
        Vec::<String>::new(),
        "control-plane server crates must never spawn subprocesses outside runtime_detection"
    );
}

#[test]
fn backend_server_write_faces_use_object_only_admission() {
    let server_src = rust_root().join("crates/backend-server/src");
    let mut files = Vec::new();
    collect_non_test_rs_files(&server_src, &mut files);
    files.sort();

    #[derive(Default)]
    struct WireAdmissionVisitor {
        bare_json_params: Vec<String>,
        raw_value_slice_calls: usize,
    }

    impl<'ast> syn::visit::Visit<'ast> for WireAdmissionVisitor {
        fn visit_fn_arg(&mut self, arg: &'ast syn::FnArg) {
            if let syn::FnArg::Typed(pat_type) = arg
                && let syn::Type::Path(type_path) = &*pat_type.ty
                && let Some(last) = type_path.path.segments.last()
                && last.ident == "Json"
            {
                self.bare_json_params.push(
                    type_path
                        .path
                        .segments
                        .iter()
                        .map(|s| s.ident.to_string())
                        .collect::<Vec<_>>()
                        .join("::"),
                );
            }
            syn::visit::visit_fn_arg(self, arg);
        }

        fn visit_expr_call(&mut self, call: &'ast syn::ExprCall) {
            if let syn::Expr::Path(expr_path) = &*call.func
                && let Some(last) = expr_path.path.segments.last()
                && last.ident == "from_slice"
                && let syn::PathArguments::AngleBracketed(args) = &last.arguments
            {
                for generic in &args.args {
                    if let syn::GenericArgument::Type(syn::Type::Path(tp)) = generic
                        && tp
                            .path
                            .segments
                            .last()
                            .is_some_and(|seg| seg.ident == "Value")
                    {
                        self.raw_value_slice_calls += 1;
                    }
                }
            }
            syn::visit::visit_expr_call(self, call);
        }
    }

    let mut bare_json_violations = Vec::new();
    let mut raw_value_sites = BTreeSet::new();

    for path in files {
        let rel = path
            .strip_prefix(&server_src)
            .expect("server relative")
            .to_string_lossy()
            .replace('\\', "/");
        let parsed = syn::parse_file(&read(&path)).expect("parse server source");
        let mut visitor = WireAdmissionVisitor::default();
        visit_non_test_items(&parsed, &mut visitor);

        if rel != "foundation/wire_admission.rs" && !visitor.bare_json_params.is_empty() {
            bare_json_violations.push(format!("{rel}: {:?}", visitor.bare_json_params));
        }
        if visitor.raw_value_slice_calls > 0 {
            raw_value_sites.insert(rel);
        }
    }

    assert_eq!(
        bare_json_violations,
        Vec::<String>::new(),
        "route handlers must use ValidatedJson<T> / ObjectOnly<T>, never bare axum::Json<T>"
    );
    assert_eq!(
        raw_value_sites,
        BTreeSet::from([
            "conversation_messaging/messaging/collaboration/runtime_control/mod.rs".to_owned(),
            "foundation/cli_invoke_observer.rs".to_owned(),
        ]),
        "closed-schema write routes must not introduce new serde_json::from_slice::<Value> parsers"
    );
}

#[test]
fn prometheus_metrics_use_literal_names_and_bounded_label_keys() {
    const ALLOWED_LABELS: &[&str] = &[
        "actual_version",
        "code",
        "command",
        "method",
        "operation",
        "outcome",
        "protocol_version",
        "query_name",
        "reason",
        "result",
        "route",
        "stage",
        "state",
        "status_class",
        "supported_version",
    ];

    #[derive(Default)]
    struct MetricsMacroVisitor {
        emitted_names: Vec<String>,
        violations: Vec<String>,
    }

    impl<'ast> syn::visit::Visit<'ast> for MetricsMacroVisitor {
        fn visit_macro(&mut self, mac: &'ast syn::Macro) {
            let last = mac.path.segments.last().map(|seg| seg.ident.to_string());
            if matches!(last.as_deref(), Some("counter" | "histogram" | "gauge")) {
                let parsed = mac.parse_body_with(|input: syn::parse::ParseStream<'_>| {
                    let metric_name: syn::LitStr = input.parse()?;
                    let mut keys = Vec::new();
                    while !input.is_empty() {
                        input.parse::<syn::Token![,]>()?;
                        if input.is_empty() {
                            break;
                        }
                        let key: syn::LitStr = input.parse()?;
                        input.parse::<syn::Token![=>]>()?;
                        let _value: syn::Expr = input.parse()?;
                        keys.push(key.value());
                    }
                    Ok((metric_name.value(), keys))
                });
                match parsed {
                    Ok((name, keys)) => {
                        if !name.starts_with("silverhand_") {
                            self.violations.push(format!(
                                "metric name must start with silverhand_, got {name:?}"
                            ));
                        } else {
                            self.emitted_names.push(name);
                        }
                        for key in keys {
                            if !ALLOWED_LABELS.contains(&key.as_str()) {
                                self.violations
                                    .push(format!("disallowed metric label key {key:?}"));
                            }
                        }
                    }
                    Err(err) => {
                        self.violations.push(format!(
                            "metrics macro must use literal metric and label names: {err}"
                        ));
                    }
                }
            }
            syn::visit::visit_macro(self, mac);
        }
    }

    let observability_registry =
        read(&rust_root().join("crates/backend-app/src/foundation/observability/mod.rs"));
    let mut all_violations = Vec::new();
    for crate_name in workspace_crates() {
        let src_dir = rust_root().join("crates").join(&crate_name).join("src");
        let mut files = Vec::new();
        collect_non_test_rs_files(&src_dir, &mut files);
        for path in files {
            let rel = path
                .strip_prefix(&rust_root())
                .expect("workspace relative")
                .to_string_lossy()
                .replace('\\', "/");
            let parsed = parse_rs_file_or_include_expr(&read(&path), &path);
            let mut visitor = MetricsMacroVisitor::default();
            visit_non_test_source(&parsed, &mut visitor);
            for name in visitor.emitted_names {
                let quoted = format!("\"{name}\"");
                if !observability_registry.contains(&quoted) {
                    all_violations.push(format!(
                        "{rel}: emitted metric {name:?} is not registered in crates/backend-app/src/foundation/observability/mod.rs"
                    ));
                }
            }
            for violation in visitor.violations {
                all_violations.push(format!("{rel}: {violation}"));
            }
        }
    }
    assert_eq!(
        all_violations,
        Vec::<String>::new(),
        "Prometheus metrics must use static silverhand_* names and bounded low-cardinality label keys"
    );
}

#[test]
fn operator_console_frontend_persists_no_token_to_web_storage() {
    let embedded_html = rust_root().join("crates/backend-app/src/foundation/operator-console.html");
    assert!(
        !embedded_html.exists(),
        "operator-console.html must remain removed from Rust backend"
    );
    let console_src = rust_root().parent().unwrap().join("apps/console/src");
    assert!(
        console_src.is_dir(),
        "apps/console/src must exist as the standalone Console frontend"
    );
    let mut files = Vec::new();
    let mut stack = vec![console_src];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                stack.push(path);
            } else if matches!(
                path.extension().and_then(|ext| ext.to_str()),
                Some("ts" | "tsx" | "js" | "jsx" | "html")
            ) {
                files.push(path);
            }
        }
    }
    assert!(
        !files.is_empty(),
        "apps/console/src must contain source files"
    );
    for path in files {
        let source = read(&path);
        for forbidden in [
            "localStorage.setItem",
            "sessionStorage.setItem",
            "document.cookie",
        ] {
            assert!(
                !source.contains(forbidden),
                "{} must keep console tokens in memory only, found {forbidden}",
                path.display()
            );
        }
    }
}
