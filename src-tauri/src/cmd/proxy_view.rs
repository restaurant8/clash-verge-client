//! A single read for the home page and both node lists. Keep full provider
//! payloads and past samples out of WebView2's UI-thread JSON decoder.
use super::{CmdResult, StringifyErr as _};
use crate::{config::Config, core::handle::Handle};
use serde::Serialize;
use serde_yaml_ng::Mapping;
use std::{collections::HashMap, time::Duration};
use tauri_plugin_mihomo::models::{DelayHistory, Proxies, Proxy, ProxyProviders, ProxyType, VehicleType};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Node<'a> {
    name: &'a str,
    #[serde(rename = "type")]
    kind: &'a ProxyType,
    history: &'a [DelayHistory],
    udp: bool,
    xudp: bool,
    tfo: bool,
    mptcp: bool,
    smux: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    provider: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    all: Option<&'a [String]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    now: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fixed: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    test_url: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    icon: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hidden: Option<bool>,
}

impl<'a> Node<'a> {
    fn from_proxy(proxy: &'a Proxy, provider: Option<&'a str>) -> Self {
        Self {
            name: &proxy.name,
            kind: &proxy.proxy_type,
            history: proxy.history.last().map_or(&[], std::slice::from_ref),
            udp: proxy.udp,
            xudp: proxy.xudp,
            tfo: proxy.tfo,
            mptcp: proxy.mptcp,
            smux: proxy.smux,
            provider,
            all: proxy.all.as_deref(),
            now: proxy.now.as_deref(),
            fixed: proxy.fixed.as_deref(),
            test_url: proxy.test_url.as_deref(),
            icon: proxy.icon.as_deref(),
            hidden: proxy.hidden,
        }
    }
}

#[derive(Serialize)]
struct View<'a> {
    incomplete: bool,
    proxies: HashMap<&'a str, Node<'a>>,
    providers: HashMap<&'a str, HashMap<&'a str, Node<'a>>>,
    order: Vec<&'a str>,
    sources: HashMap<&'a str, Vec<&'a str>>,
}

fn needs_providers(proxies: &Proxies) -> bool {
    proxies
        .proxies
        .values()
        .filter_map(|p| p.all.as_deref())
        .flatten()
        .any(|member| !proxies.proxies.contains_key(member))
}

fn encode_view(
    proxies: &Proxies,
    providers: Option<&ProxyProviders>,
    config: Option<&Mapping>,
) -> serde_json::Result<String> {
    let mut view = View {
        incomplete: providers.is_none() && needs_providers(proxies),
        proxies: proxies
            .proxies
            .iter()
            .map(|(name, p)| (name.as_str(), Node::from_proxy(p, None)))
            .collect(),
        providers: HashMap::new(),
        order: Vec::new(),
        sources: HashMap::new(),
    };
    for group in config
        .and_then(|c| c.get("proxy-groups"))
        .and_then(|v| v.as_sequence())
        .into_iter()
        .flatten()
    {
        let Some(name) = group.get("name").and_then(|v| v.as_str()) else {
            continue;
        };
        if name.is_empty() || name == "GLOBAL" || view.sources.contains_key(name) {
            continue;
        }
        let sources = group
            .get("use")
            .and_then(|v| v.as_sequence())
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str())
            .collect();
        view.order.push(name);
        view.sources.insert(name, sources);
    }
    if let Some(providers) = providers {
        for (name, provider) in &providers.providers {
            if !matches!(
                provider.vehicle_type,
                VehicleType::HTTP | VehicleType::File | VehicleType::Inline
            ) {
                continue;
            }
            let extra: HashMap<_, _> = provider
                .proxies
                .iter()
                .filter(|p| !view.proxies.contains_key(p.name.as_str()))
                .map(|p| (p.name.as_str(), Node::from_proxy(p, Some(name))))
                .collect();
            if !extra.is_empty() {
                view.providers.insert(name, extra);
            }
        }
    }
    serde_json::to_string(&view)
}

#[tauri::command]
pub async fn get_proxy_view() -> CmdResult<tauri::ipc::Response> {
    // Cold start may only have a generated draft until the first reload.
    let runtime = Config::runtime().await;
    let committed = runtime.data_arc();
    let runtime = if committed.config.is_some() {
        committed
    } else {
        runtime.latest_arc()
    };
    // Drop each core read guard before awaiting any provider or CPU work.
    let proxies = tokio::time::timeout(Duration::from_secs(5), async {
        Handle::mihomo().await.get_proxies().await
    })
    .await
    .map_err(|_| "本地服务尚未准备好")?
    .stringify_err()?;
    let providers = if needs_providers(&proxies) {
        tokio::time::timeout(Duration::from_millis(1800), async {
            Handle::mihomo().await.get_proxy_providers().await
        })
        .await
        .ok()
        .and_then(Result::ok)
    } else {
        None
    };
    tokio::task::spawn_blocking(move || {
        encode_view(&proxies, providers.as_ref(), runtime.config.as_ref()).map(tauri::ipc::Response::new)
    })
    .await
    .stringify_err()?
    .stringify_err()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn compact_view_skips_extra_calls_and_does_not_duplicate_history() {
        let nodes: Proxies = serde_json::from_value(json!({"proxies":{
            "A":{"name":"A","type":"Selector","all":["HK"]},
            "HK":{"name":"HK","type":"Shadowsocks","history":[{"delay":10},{"delay":20}],"unused":"large"}
        }}))
        .unwrap();
        assert!(!needs_providers(&nodes));
        let value: serde_json::Value = serde_json::from_str(&encode_view(&nodes, None, None).unwrap()).unwrap();
        assert_eq!(value["proxies"]["HK"]["history"].as_array().unwrap().len(), 1);
        assert_eq!(value["proxies"]["HK"]["history"][0]["delay"], 20);
        assert!(value["proxies"]["HK"].get("unused").is_none());
    }
    #[test]
    fn provider_names_and_group_order_survive_a_collision() {
        let nodes: Proxies = serde_json::from_value(json!({"proxies":{"A":{"name":"A","all":["HK"]}}})).unwrap();
        assert!(needs_providers(&nodes));
        let providers: ProxyProviders = serde_json::from_value(json!({"providers":{
            "one":{"vehicleType":"HTTP","proxies":[{"name":"HK"}]},
            "two":{"vehicleType":"File","proxies":[{"name":"HK"}]}
        }}))
        .unwrap();
        let config: Mapping = serde_yaml_ng::from_str("proxy-groups: [{ name: B }, { name: A, use: [two] }]").unwrap();
        let value: serde_json::Value =
            serde_json::from_str(&encode_view(&nodes, Some(&providers), Some(&config)).unwrap()).unwrap();
        assert_eq!(value["order"], json!(["B", "A"]));
        assert_eq!(value["sources"]["A"], json!(["two"]));
        assert_eq!(value["providers"]["one"]["HK"]["provider"], "one");
        assert_eq!(value["providers"]["two"]["HK"]["provider"], "two");
    }
}
