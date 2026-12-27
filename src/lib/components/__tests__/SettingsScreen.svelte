<!-- A settings topic inside the real `SettingsFrame`, which owns its title, "Saved" and Save bar. -->
<script lang="ts">
	import type { Component } from "svelte";
	import SettingsFrame from "#lib/components/settings/SettingsFrame.svelte";
	import LucideInfo from "~icons/lucide/info";

	let { screen: Screen, props = {} }: { screen: Component; props?: Record<string, unknown> } =
		$props();
	const groups = [
		{
			label: "Group",
			topics: [
				{ key: "here", href: "/area/here", label: "This topic", icon: LucideInfo },
				{ key: "there", href: "/area/there", label: "Another topic", icon: LucideInfo },
			],
		},
	];
</script>

<SettingsFrame title="Area" label="Area sections" home="/area" current="here" {groups}>
	<Screen {...props} />
</SettingsFrame>
