<?php

// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later

declare(strict_types=1);

namespace APS\Common;

/**
 * What an app's mount point holds until its JavaScript starts: core's spinner, and a failure line that CSS alone
 * reveals after 20 s, so it shows when the script is broken. Vue empties the mount point when the app starts, this
 * style included.
 *
 * Depends on no OCP class — bare PHP.
 */
final class StartupScreen {
	/**
	 * The HTML to print inside the mount point.
	 *
	 * @param string $name the app's shown name, as plain text
	 */
	public static function html(string $name): string {
		$name = htmlspecialchars($name);

		return <<<HTML
			<div class="aps-startup">
				<style>
					/* #content is a flex row: the mount point has to grow for the spinner to be centred in the app area. */
					:has(> .aps-startup) { flex-grow: 1; }
					.aps-startup { display: grid; grid-template-rows: 1fr 32px 1fr; height: 100%; background-color: var(--color-main-background); }
					.aps-startup .icon-loading { grid-row: 2; }
					.aps-startup p { grid-row: 3; padding: 16px; color: var(--color-text-maxcontrast); text-align: center; visibility: hidden; animation: aps-startup-failure 0s 20s forwards; }
					@keyframes aps-startup-failure { to { visibility: visible; } }
				</style>
				<div class="icon-loading" role="status"><span class="hidden-visually">Cargando…</span></div>
				<p role="alert">«{$name}» no se pudo cargar. Recarga la página y, si sigue igual, avisa al administrador.</p>
			</div>
			HTML;
	}
}
