// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
import { h } from 'vue'
import NcLoadingIcon from '@nextcloud/vue/components/NcLoadingIcon'

/**
 * The one spinner of a wait inside an app: NcLoadingIcon at 32 px, or at 20 px as a button's icon, with no text on
 * screen. Plain JavaScript, so an app needs no .vue loader for src/aps/.
 *
 * @param props - What the caller gives.
 * @param props.label - What a screen reader says.
 * @param props.inButton - Whether it is a busy button's icon.
 */
export function Spinner({ label, inButton }) {
	return h(NcLoadingIcon, { name: label, size: inButton ? 20 : 32 })
}
Spinner.props = {
	label: { type: String, default: 'Cargando…' },
	inButton: Boolean,
}
