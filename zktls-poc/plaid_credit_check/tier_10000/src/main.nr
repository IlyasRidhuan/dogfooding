use plaid_credit_check_lib::{verify_credit_tier, MAX_CONTENT_LEN, MAX_URL_LEN, N};

// Tier: credit limit >= 10000. Distinct circuit / vk_hash from the other tiers.
fn main(
    owner_id: pub Field,
    min_credit_limit: pub Field,
    hash: [u8; 32],
    signature: [u8; 64],
    request_urls: [BoundedVec<u8, MAX_URL_LEN>; 2],
    data_hashes: [[u8; 32]; N],
    contents: [BoundedVec<u8, MAX_CONTENT_LEN>; N],
) -> pub Field {
    verify_credit_tier::<10000>(
        owner_id,
        min_credit_limit,
        hash,
        signature,
        request_urls,
        data_hashes,
        contents,
    )
}
