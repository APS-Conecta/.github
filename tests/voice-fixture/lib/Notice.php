<?php

// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * What a person reads while «Escriba
 * Virtual» is off: the section's name, split by a line break, is not an imperative.
 */
class Notice {
	public const OFF = '«Escriba Virtual» no está disponible para ti. Pide a quien administra «IA» que te lo active.';
	public const RETRY = 'No se guardó. Inténtalo de nuevo y revisa tu conexión.';
	// Never hard-deleted; retire them instead.
	/**
	 * Asks on every create, update, complete, retire and restore: retire one by hand, or revert the import.
	 */
}
