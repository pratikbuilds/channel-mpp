use std::str::FromStr;

use anchor_lang::prelude::*;
use chrono::DateTime;

use crate::errors::ChannelError;

pub struct ParsedVoucher {
    pub channel_id: Pubkey,
    pub cumulative_amount: u64,
    pub expires_at: Option<i64>,
}

pub fn parse_voucher_data(voucher_data: &[u8]) -> Result<ParsedVoucher> {
    let voucher_str =
        std::str::from_utf8(voucher_data).map_err(|_| error!(ChannelError::MalformedVoucher))?;
    let (channel_id_str, amount_str, expires_at) =
        if let Some(rest) = voucher_str.strip_prefix("{\"channelId\":\"") {
            parse_canonical_voucher_rest(rest)?
        } else {
            return err!(ChannelError::MalformedVoucher);
        };

    let channel_id = Pubkey::from_str(channel_id_str)
        .map_err(|_| error!(ChannelError::InvalidVoucherChannel))?;
    let cumulative_amount = amount_str
        .parse::<u64>()
        .map_err(|_| error!(ChannelError::InvalidVoucherAmount))?;

    Ok(ParsedVoucher {
        channel_id,
        cumulative_amount,
        expires_at,
    })
}

fn parse_canonical_voucher_rest(rest: &str) -> Result<(&str, &str, Option<i64>)> {
    let (channel_id_str, amount_rest) = rest
        .split_once("\",\"cumulativeAmount\":\"")
        .ok_or_else(|| error!(ChannelError::MalformedVoucher))?;

    if let Some((amount_str, expires_rest)) = amount_rest.split_once("\",\"expiresAt\":\"") {
        let expires_at_str = expires_rest
            .strip_suffix("\"}")
            .ok_or_else(|| error!(ChannelError::MalformedVoucher))?;
        Ok((
            channel_id_str,
            amount_str,
            Some(parse_expires_at(expires_at_str)?),
        ))
    } else {
        let amount_str = amount_rest
            .strip_suffix("\"}")
            .ok_or_else(|| error!(ChannelError::MalformedVoucher))?;
        Ok((channel_id_str, amount_str, None))
    }
}

fn parse_expires_at(expires_at: &str) -> Result<i64> {
    let parsed = DateTime::parse_from_rfc3339(expires_at)
        .map_err(|_| error!(ChannelError::InvalidVoucherExpiration))?;
    Ok(parsed.timestamp())
}
