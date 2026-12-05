-- K Rendering doesn't offer monocouche render (silicone only), so it comes off the service list.
-- Past enquiries keep the slug in their services array; none existed when this ran.
delete from public.kr_services where slug = 'monocouche-render';
